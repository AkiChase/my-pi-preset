"""Git worktree lifecycle operations and read-only host material queries."""
from __future__ import annotations

import json
import os
from pathlib import Path
import stat
import subprocess
import sys

from common.config import get_worktree_config
from common.tasks import iter_active_tasks

from .diagnostics import DiagnosticError, issues_for
from .records import (
    canonical,
    cleanup_legacy,
    contains,
    git,
    resolve_base,
    source_for,
    source_lock,
    validate_branch,
)


def _default_branch(root: str) -> str | None:
    code, output, _ = _git_result(root, ["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"])
    if code != 0:
        return None
    prefix = "refs/remotes/origin/"
    return output[len(prefix):] if output.startswith(prefix) and output != prefix else None


def _git_result(root: str, args: list[str], *, timeout: int = 30) -> tuple[int, str, str]:
    env = {key: value for key, value in os.environ.items() if not key.startswith("GIT_")}
    env["GIT_OPTIONAL_LOCKS"] = "0"
    result = subprocess.run(
        ["git", "-C", str(root), *args],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        env=env,
        timeout=timeout,
    )
    return result.returncode, result.stdout.strip(), result.stderr.strip()


def _context(cwd: str) -> tuple[dict, dict, str | None]:
    source, _ = source_for(cwd)
    rows = source["worktrees"]
    main = next((row for row in rows if not row["bare"]), None)
    if main is None:
        raise ValueError("Repository has no main worktree checkout")
    return source, main, _default_branch(source["root"])


def _main_root(main: dict) -> str:
    return main["path"]


def _worktree_config(main: dict) -> dict[str, object]:
    return get_worktree_config(Path(_main_root(main)))


def _path_from(base: str, raw: str) -> str:
    path = Path(raw)
    if not path.is_absolute():
        path = Path(base) / path
    return str(canonical(path))


def _branch_exists(root: str, branch: str) -> bool:
    code, _, _ = _git_result(root, ["show-ref", "--verify", "--quiet", f"refs/heads/{branch}"])
    if code not in (0, 1):
        raise ValueError(f"Could not inspect branch {branch}")
    return code == 0


def _upstream(root: str, branch: str) -> str | None:
    output = git(root, ["for-each-ref", "--format=%(upstream)", f"refs/heads/{branch}"])
    return output or None


def _post_create_environment(target: str, main: str, branch: str, base_ref: str) -> dict[str, str]:
    env = dict(os.environ)
    env.update(
        WORKTREE_PATH=target,
        MAIN_WORKTREE_PATH=main,
        BRANCH=branch,
        BASE_REF=base_ref,
        PYTHONDONTWRITEBYTECODE="1",
    )
    return env


def _run_post_create(commands: list[str], *, target: str, main: str, branch: str, base_ref: str) -> None:
    env = _post_create_environment(target, main, branch, base_ref)
    for command in commands:
        result = subprocess.run(command, shell=True, cwd=target, env=env)
        if result.returncode != 0:
            raise ValueError(
                f"worktree.post_create command failed with exit code {result.returncode}: {command}\n"
                f"The worktree was retained at {target}. Fix the command or environment, then run "
                f"python3 .trellis/scripts/worktree.py init --path {target} --confirm"
            )


def _create_task(target: str, title: str, slug: str | None, default_branch: str | None, base_ref: str) -> str:
    if not default_branch and base_ref.startswith("refs/remotes/origin/"):
        default_branch = base_ref.removeprefix("refs/remotes/origin/")
    if not default_branch and base_ref.startswith("origin/"):
        default_branch = base_ref.removeprefix("origin/")
    if not default_branch:
        raise ValueError("--task requires the remote default branch; restore refs/remotes/origin/HEAD or use --base origin/<branch>")
    args = [
        sys.executable,
        str(Path(target) / ".trellis/scripts/task.py"),
        "create",
        title,
        "--description",
        title,
        "--no-start",
        "--base-branch",
        default_branch,
    ]
    if slug:
        args.extend(["--slug", slug])
    result = subprocess.run(args, cwd=target, capture_output=True, text=True, encoding="utf-8", errors="replace")
    if result.returncode != 0:
        detail = result.stderr.strip() or result.stdout.strip() or "no diagnostic output"
        raise ValueError(f"task.py create failed with exit code {result.returncode}: {detail}")
    return result.stdout.strip()


def _assert_destination(main: str, destination: str, rows: list[dict]) -> None:
    if contains(destination, main):
        raise ValueError("Worktree destination cannot equal or contain the main worktree")
    for row in rows:
        if row["path"] == destination:
            raise ValueError(f"Worktree destination overlaps registered worktree: {row['path']}")
        if row["path"] != main and (contains(destination, row["path"]) or contains(row["path"], destination)):
            raise ValueError(f"Worktree destination overlaps registered worktree: {row['path']}")
    for metadata in (".git", ".trellis", ".pi"):
        if contains(str(Path(main) / metadata), destination):
            raise ValueError(f"Worktree destination cannot be inside {metadata}")


def _create_plan(cwd: str, branch: str, base: str | None, path: str | None, task: str | None, slug: str | None) -> tuple[dict, dict, dict, str | None, str, str]:
    source, main, default_branch = _context(cwd)
    root = _main_root(main)
    validate_branch(root, branch)
    if _branch_exists(root, branch):
        raise ValueError(f"Branch already exists: {branch}")
    if slug and not task:
        raise ValueError("--slug requires --task")
    base_ref = base or (f"origin/{default_branch}" if default_branch else None)
    if not base_ref:
        raise ValueError("Remote default branch is unavailable (refs/remotes/origin/HEAD is missing); pass --base <ref> explicitly")
    base_commit = resolve_base(root, base_ref)
    config = _worktree_config(main)
    directory = str(config["dir"])
    raw_path = path if path is not None else str(Path(directory) / branch.replace("/", "-"))
    destination = _path_from(root, raw_path)
    _assert_destination(root, destination, source["worktrees"])
    if os.path.lexists(destination):
        raise ValueError(f"Destination already exists: {destination}; nothing will be overwritten")
    commands = list(config["post_create"])
    plan = {
        "action": "create",
        "branch": branch,
        "baseRef": base_ref,
        "baseCommit": base_commit,
        "worktreePath": destination,
        "mainWorktreePath": root,
        "postCreate": commands,
        "task": task,
        "slug": slug,
    }
    return plan, source, main, default_branch, base_ref, base_commit


def _create(cwd: str, branch: str, base: str | None, path: str | None, task: str | None, slug: str | None, confirm: bool) -> dict:
    plan, source, main, default_branch, base_ref, base_commit = _create_plan(cwd, branch, base, path, task, slug)
    if not confirm:
        return {**plan, "preview": True, "note": "Creation preview. Repeat with --confirm only after user authorization."}
    root = _main_root(main)
    with source_lock(root):
        plan, source, main, default_branch, base_ref, base_commit = _create_plan(cwd, branch, base, path, task, slug)
        destination = plan["worktreePath"]
        Path(destination).parent.mkdir(parents=True, exist_ok=True)
        git(root, ["worktree", "add", "--no-track", "-b", branch, "--", destination, base_ref])
        try:
            fresh = source_for(destination)[0]
            row = next((item for item in fresh["worktrees"] if item["path"] == destination), None)
            if not row or row["branch"] != branch or row["head"] != base_commit:
                raise ValueError("Created worktree identity does not match the confirmed plan")
            if _upstream(destination, branch):
                raise ValueError("Created branch unexpectedly has an upstream; --no-track was not honored")
            _run_post_create(plan["postCreate"], target=destination, main=root, branch=branch, base_ref=base_ref)
            task_output = _create_task(destination, task, slug, default_branch, base_ref) if task else None
        except Exception as error:
            raise ValueError(f"{error}. Worktree and branch were retained at {destination}; no cleanup was attempted.") from error
    return {
        **plan,
        "preview": False,
        "taskOutput": task_output,
        "note": "Worktree created without an upstream. Initialization commands completed.",
    }


def _linked_target(cwd: str, path: str | None) -> tuple[dict, dict, dict, str]:
    source, main, default_branch = _context(cwd)
    target = _path_from(cwd, path) if path is not None else source["root"]
    row = next((item for item in source["worktrees"] if item["path"] == target), None)
    if row is None or row["bare"] or not row["branch"]:
        raise ValueError("init requires an existing branch-backed linked Git worktree")
    if target == _main_root(main):
        raise ValueError("init targets a linked worktree, not the main worktree")
    target_source = source_for(target)[0]
    if target_source["commonDir"] != source["commonDir"] or target_source["root"] != target:
        raise ValueError("Target is not a linked worktree of this repository")
    return source, main, row, target


def _init_plan(cwd: str, path: str | None) -> tuple[dict, dict, dict, str, str | None, str | None, list[str]]:
    source, main, row, target = _linked_target(cwd, path)
    default_branch = _default_branch(source["root"])
    default_ref = f"origin/{default_branch}" if default_branch else None
    upstream = _upstream(target, row["branch"])
    unset = bool(default_ref and upstream in (default_ref, f"refs/remotes/{default_ref}"))
    base_ref = default_ref or "HEAD"
    commands = list(_worktree_config(main)["post_create"])
    plan = {
        "action": "init",
        "worktreePath": target,
        "mainWorktreePath": _main_root(main),
        "branch": row["branch"],
        "upstream": upstream,
        "unsetUpstream": unset,
        "baseRef": base_ref,
        "postCreate": commands,
    }
    return plan, source, main, target, default_branch, upstream, commands


def _init(cwd: str, path: str | None, confirm: bool) -> dict:
    plan, source, main, target, default_branch, upstream, commands = _init_plan(cwd, path)
    if not confirm:
        return {**plan, "preview": True, "note": "Initialization preview. Repeat with --confirm only after user authorization."}
    with source_lock(_main_root(main)):
        plan, source, main, target, default_branch, upstream, commands = _init_plan(cwd, path)
        branch = plan["branch"]
        if plan["unsetUpstream"]:
            git(target, ["branch", "--unset-upstream", branch])
        _run_post_create(commands, target=target, main=_main_root(main), branch=branch, base_ref=str(plan["baseRef"]))
    return {**plan, "preview": False, "note": "Linked worktree initialized."}


def _active_tasks(root: str) -> list[dict[str, str]]:
    store = Path(root) / ".trellis/tasks"
    if not store.is_dir():
        return []
    return [
        {"dir": item.dir_name, "title": item.title, "status": item.status}
        for item in iter_active_tasks(store)
    ]


def _status(root: str) -> tuple[bool | None, str | None]:
    code, output, error = _git_result(root, ["status", "--porcelain"])
    if code != 0:
        return None, error or "git status failed"
    return not bool(output), None


def _divergence(root: str, default_ref: str | None) -> tuple[int | None, int | None, bool | None]:
    if not default_ref:
        return None, None, None
    code, output, _ = _git_result(root, ["rev-list", "--left-right", "--count", f"{default_ref}...HEAD"])
    if code == 0:
        behind, ahead = (int(value) for value in output.split())
    else:
        ahead = behind = None
    code, _, _ = _git_result(root, ["merge-base", "--is-ancestor", "HEAD", default_ref])
    merged = True if code == 0 else False if code == 1 else None
    return ahead, behind, merged


def _list(cwd: str) -> dict:
    source, main, default_branch = _context(cwd)
    default_ref = f"origin/{default_branch}" if default_branch else None
    worktrees = []
    for row in source["worktrees"]:
        clean, error = _status(row["path"]) if not row["bare"] else (None, None)
        ahead, behind, merged = _divergence(row["path"], default_ref) if not row["bare"] else (None, None, None)
        worktrees.append({
            "path": row["path"],
            "branch": row["branch"],
            "detached": not row["bare"] and row["branch"] is None,
            "main": row["path"] == _main_root(main),
            "bare": row["bare"],
            "clean": clean,
            "ahead": ahead,
            "behind": behind,
            "merged": merged,
            "activeTasks": _active_tasks(row["path"]) if not row["bare"] else [],
            "error": error,
        })
    return {
        "defaultBranch": default_branch,
        "defaultRef": default_ref,
        "worktrees": worktrees,
        "note": "Worktree status is relative to the local remote default branch; no network access was used.",
    }


def _pid_alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True


def _check_active_source_executions(target: str) -> None:
    """Refuse removing a worktree with active or unreadable source-execution records."""
    executions_root = Path(target) / ".trellis/.runtime/pi-trellis/source-executions"
    if not os.path.lexists(executions_root):
        return
    root_stat = os.lstat(executions_root)
    if stat.S_ISLNK(root_stat.st_mode) or not stat.S_ISDIR(root_stat.st_mode):
        raise ValueError("Unsafe source-executions directory in target worktree; refusing removal")
    active: list[str] = []
    for task_entry in sorted(os.listdir(executions_root)):
        task_path = executions_root / task_entry
        task_stat = os.lstat(task_path)
        if stat.S_ISLNK(task_stat.st_mode):
            raise ValueError(f"Unsafe symlink in target worktree source-executions: {task_entry}")
        if not stat.S_ISDIR(task_stat.st_mode):
            raise ValueError(f"Unexpected non-directory entry in target worktree source-executions: {task_entry}")
        for record_entry in sorted(os.listdir(task_path)):
            if not record_entry.endswith(".json"):
                continue
            record_path = task_path / record_entry
            record_stat = os.lstat(record_path)
            if stat.S_ISLNK(record_stat.st_mode) or not stat.S_ISREG(record_stat.st_mode):
                raise ValueError(f"Unsafe source execution record in target worktree: {task_entry}/{record_entry}")
            try:
                data = json.loads(record_path.read_text(encoding="utf-8"))
            except (OSError, UnicodeError, json.JSONDecodeError) as error:
                raise ValueError(f"Unreadable source execution record in target worktree ({task_entry}/{record_entry}): {error}") from error
            if not isinstance(data, dict) or not isinstance(data.get("ownerPid"), int) or isinstance(data.get("ownerPid"), bool) or data["ownerPid"] <= 0:
                raise ValueError(f"Malformed source execution record in target worktree: {task_entry}/{record_entry}")
            if _pid_alive(data["ownerPid"]):
                role = data.get("role") if isinstance(data.get("role"), str) else "unknown"
                task_dir = data.get("taskDir") if isinstance(data.get("taskDir"), str) else task_entry
                active.append(f"{role} ({task_dir}, pid={data['ownerPid']})")
    if active:
        raise ValueError(
            f"Target worktree has {len(active)} active source execution record(s) under "
            f".trellis/.runtime/pi-trellis/source-executions/ ({', '.join(active)}); "
            "stop running dispatches before removing worktree"
        )


def _remove_target(cwd: str, path: str | None, branch: str | None, integrated_into: str | None, delete_branch: bool) -> tuple[dict, dict, dict, str, str]:
    source, main, default_branch = _context(cwd)
    if path is not None:
        target = _path_from(cwd, path)
        row = next((item for item in source["worktrees"] if item["path"] == target), None)
    else:
        matches = [item for item in source["worktrees"] if item["branch"] == branch]
        if len(matches) != 1:
            raise ValueError(f"Expected one worktree for branch {branch}, found {len(matches)}")
        row = matches[0]
        target = row["path"]
    if row is None or row["bare"] or not row["branch"]:
        raise ValueError("remove requires an existing branch-backed linked worktree")
    if row["path"] == _main_root(main) or row["path"] == source["worktrees"][0]["path"]:
        raise ValueError("Refusing to remove the main worktree")
    if row["path"] == source["root"]:
        raise ValueError("Refusing to remove the current checkout directory")
    _check_active_source_executions(target)
    clean, error = _status(target)
    if clean is None:
        raise ValueError(error or "Could not inspect worktree status")
    if not clean:
        raise ValueError("Worktree has staged/unstaged/untracked changes; refusing removal")
    integrated_ref = integrated_into or (f"origin/{default_branch}" if default_branch else None)
    if not integrated_ref:
        raise ValueError("Remote default branch is unavailable; pass --integrated-into <ref> explicitly")
    integrated_commit = resolve_base(source["root"], integrated_ref)
    code, _, merge_error = _git_result(target, ["merge-base", "--is-ancestor", "HEAD", integrated_commit])
    if code == 1:
        raise ValueError(f"Worktree HEAD is not integrated into {integrated_ref}; refusing removal")
    if code != 0:
        raise ValueError(merge_error or f"Could not verify integration into {integrated_ref}")
    plan = {
        "action": "remove",
        "worktreePath": target,
        "branch": row["branch"],
        "integratedInto": integrated_ref,
        "integratedCommit": integrated_commit,
        "deleteBranch": delete_branch,
    }
    return plan, source, main, target, integrated_ref


def _remove(cwd: str, path: str | None, branch: str | None, integrated_into: str | None, delete_branch: bool, confirm: bool) -> dict:
    plan, source, main, target, integrated_ref = _remove_target(cwd, path, branch, integrated_into, delete_branch)
    if not confirm:
        return {**plan, "preview": True, "note": "Removal preview. Repeat with --confirm only after user authorization."}
    with source_lock(_main_root(main)):
        plan, source, main, target, integrated_ref = _remove_target(cwd, path, branch, integrated_into, delete_branch)
        git(source["root"], ["worktree", "remove", "--", target])
        if delete_branch:
            try:
                git(source["root"], ["branch", "-d", plan["branch"]])
            except ValueError as error:
                raise ValueError(f"Worktree was removed, but branch deletion was refused: {error}") from error
    return {**plan, "preview": False, "note": "Worktree removed without force." + (" Branch deleted with git branch -d." if delete_branch else " Branch retained.")}


def query(cwd: str, task=None, ready: bool = False, role: str | None = None) -> dict:
    """Read-only host query used by query-worktree.py."""
    if ready and task is None:
        raise DiagnosticError("invalid_task", "Ready query requires an explicit task")
    if ready and role is None:
        raise DiagnosticError("invalid_role", "Ready query requires an explicit role")
    if role is not None:
        from .materials import role_name
        role_name(role)
    source, local = source_for(cwd)
    result = dict(source=source, local=local, issues=[])
    if task is not None:
        result["binding"] = None
        if role is not None:
            try:
                from .materials import source_materials
                result["materials"] = source_materials(source["root"], task, role, approved=True)
            except (ValueError, OSError, UnicodeError) as error:
                if ready:
                    raise
                result["issues"] = issues_for(error)
                result["materials"] = dict(state="invalid", role=role, issues=result["issues"])
    return result


def manage(action: str, cwd: str, confirm: bool = False, path: str | None = None, branch: str | None = None,
           base: str | None = None, integrated_into: str | None = None, task: str | None = None,
           slug: str | None = None, delete_branch: bool = False) -> dict:
    if action == "cleanup-legacy":
        source, _ = source_for(cwd)
        return cleanup_legacy(Path(source["root"]), confirm)
    if action == "create":
        return _create(cwd, branch, base, path, task, slug, confirm)
    if action == "init":
        return _init(cwd, path, confirm)
    if action == "list":
        return _list(cwd)
    if action == "remove":
        return _remove(cwd, path, branch, integrated_into, delete_branch, confirm)
    raise ValueError(f"Unsupported worktree action: {action}")
