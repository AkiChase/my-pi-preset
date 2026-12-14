"""Management transitions. Only confirmed operations acquire the source lock."""
import os
from pathlib import Path
import uuid

from .records import (
    active_execution, active_source_execution, assert_destination, atomic_json, binding_file, binding_problems,
    canonical, contains, execution_dir, git, list_executions, marker_file, now,
    read_binding, read_marker, repository, require_ignored, running_executions,
    resolve_base, runtime, same_identity, source_for, source_lock, task_slug,
    validate_branch, worktree_directory,
)
from .materials import prepare, task_record, validate_ready, source_materials, role_name, ROLES
from .diagnostics import DiagnosticError, issues_for



def checked_binding(source, task):
    b = read_binding(source["root"], task)
    if b and (b["sourceRoot"] != source["root"] or b["repositoryIdentity"] != source["commonDir"] or b["taskDir"] != task):
        raise DiagnosticError("binding_identity_invalid", "Authoritative binding identity does not match source/task")
    return b


def require_identity(b, source):
    problems = binding_problems(b, source)
    if problems:
        raise DiagnosticError("binding_identity_invalid", "; ".join(problems))


def query(cwd, task=None, ready=False, role=None):
    # Read-only, including when called while the host already holds the lock.
    if ready and task is None:
        raise DiagnosticError("invalid_task", "Ready query requires an explicit task")
    if ready and role is None:
        raise DiagnosticError("invalid_role", "Ready query requires an explicit role")
    if role is not None:
        role_name(role)
    source, local = source_for(cwd)
    result = dict(source=source, local=local, issues=[])
    if task is not None:
        # Runtime queries never interpret legacy bindings. The old management
        # CLI retains its own explicitly invoked inspection/lifecycle paths.
        result["binding"] = None
        if role is not None:
            try:
                result["materials"] = source_materials(source["root"], task, role, approved=True)
            except (ValueError, OSError, UnicodeError) as error:
                if ready:
                    raise
                result["issues"] = issues_for(error)
                result["materials"] = dict(state="invalid", role=role, issues=result["issues"])
    return result


def publish(b):
    atomic_json(binding_file(b["sourceRoot"], b["taskDir"]), b)
    atomic_json(marker_file(b["worktreePath"]), b)


def fresh_binding(source, task, expected):
    b = checked_binding(repository(source["root"]), task)
    if not b or not same_identity(b, expected):
        raise ValueError("Binding changed before operation; inspect and retry")
    return b


def remove(b, cwd, integrated_into, confirm):
    if active_execution(b):
        raise ValueError("Cannot remove a running/unknown execution; stop or explicitly recover it first")
    if any(contains(b["worktreePath"], canonical(directory)) for directory in (cwd, os.getcwd())):
        raise ValueError("Cannot remove the current working directory")
    stale = not os.path.lexists(b["worktreePath"])
    ignored = ""
    saved = None
    if not stale:
        if git(b["worktreePath"], ["status", "--porcelain"]):
            raise ValueError("Worktree has staged/unstaged/untracked changes; refusing removal")
        if not integrated_into:
            raise ValueError("Specify --integrated-into: the user-approved reference preserving worktree commits")
        tip = git(b["worktreePath"], ["rev-parse", "HEAD"])
        saved = resolve_base(b["sourceRoot"], integrated_into)
        git(b["sourceRoot"], ["merge-base", "--is-ancestor", tip, saved])
        ignored = git(b["worktreePath"], ["ls-files", "--others", "--ignored", "--exclude-standard"])
    if confirm:
        if not stale:
            if active_execution(b) or git(b["worktreePath"], ["status", "--porcelain"]):
                raise ValueError("Worktree changed before removal")
            tip = git(b["worktreePath"], ["rev-parse", "HEAD"])
            git(b["sourceRoot"], ["merge-base", "--is-ancestor", tip, saved])
            git(b["sourceRoot"], ["worktree", "remove", "--", b["worktreePath"]])
        for file, _ in list_executions(b):
            file.unlink(missing_ok=True)
        try:
            execution_dir(b).rmdir()
        except OSError:
            pass  # Absent, or holds unrelated files that are preserved.
        binding_file(b["sourceRoot"], b["taskDir"]).unlink(missing_ok=True)
    return dict(binding=b, preview=not confirm, ignored=ignored, note=f"{'Removed/unbound' if confirm else 'Removal preview'}. Ignored files at risk:\n{ignored or '(none)'}. No branch deleted.")


def manage(action, cwd, task=None, confirm=False, path=None, branch=None, base=None, integrated_into=None, role=None):
    if action == "cleanup-legacy":
        from .records import cleanup_legacy, source_for
        source, _ = source_for(cwd)
        return cleanup_legacy(Path(source["root"]), confirm)
    source, local = source_for(cwd)
    task_slug(task)
    b = checked_binding(source, task)
    if action == "status":
        if not b:
            return dict(note="No worktree binding for this task.")
        problems = binding_problems(b, source)
        status = git(b["worktreePath"], ["status", "--short"]) if not problems else None
        executions = [r for _, r in list_executions(b)]
        execution = max(executions, key=lambda r: r.get("createdAt", "")) if executions else None
        running = running_executions(b)
        materials = {}
        if not problems:
            for selected_role in ROLES:
                try:
                    materials[selected_role] = prepare(b, selected_role)
                except (ValueError, OSError, UnicodeError) as error:
                    materials[selected_role] = dict(state="invalid", role=selected_role, issues=issues_for(error))
        summary = ", ".join(f"{r['role']} {r['state']}" for r in running) or "none"
        return dict(binding=b, problems=problems, gitStatus=status, execution=execution, executions=executions, materials=materials, issues=[item for value in materials.values() for item in value.get("issues", [])], note=f"Preparation: {b['preparationState']}. Execution: {summary}.")
    if action in ("prepare", "remove", "recover"):
        if not b:
            raise ValueError("Task has no worktree binding; create or adopt first")
        if action == "remove":
            if os.path.lexists(b["worktreePath"]):
                require_identity(b, source)
            if not confirm:
                return remove(b, cwd, integrated_into, False)
            with source_lock(source["root"]):
                b = fresh_binding(source, task, b)
                if os.path.lexists(b["worktreePath"]):
                    require_identity(b, repository(source["root"]))
                return remove(b, cwd, integrated_into, True)
        if action == "recover":
            # Recovery may repair a failed marker publication, but not changed Git identity.
            target = repository(b["worktreePath"])
            if target["root"] != b["worktreePath"] or target["commonDir"] != b["repositoryIdentity"] or not any(r["path"] == b["worktreePath"] and r["branch"] == b["branch"] for r in target["worktrees"]):
                raise ValueError("Cannot recover a missing or changed worktree identity")
            if active_execution(b):
                raise ValueError("Execution owner process is still alive; stop through the provider instead of releasing its lease")
            if not confirm:
                return dict(binding=b, preview=True, note="Recovery resets preparation to unprepared and removes only dead-owner execution records; no files are overwritten.")
            with source_lock(source["root"]):
                b = fresh_binding(source, task, b)
                if active_execution(b):
                    raise ValueError("Execution owner is alive; cannot recover lease")
                for file, _ in list_executions(b):
                    file.unlink(missing_ok=True)
                b["preparationState"] = "unprepared"
                b.pop("lastError", None)
                publish(b)
                return dict(binding=b, note="Recovered to unprepared; run prepare before dispatch.")
        require_identity(b, source)
        if active_execution(b):
            raise DiagnosticError("execution_active", "Task worktree has an active/unknown execution")
        selected_role = role_name(role or "implement")
        if b["preparationState"] == "ready":
            materials = validate_ready(b, selected_role)
            return dict(binding=b, reused=True, materials=materials, issues=[], note="Already prepared; current source role materials validated without synchronization or target lifecycle writes.")
        if b["preparationState"] in ("error", "creating", "preparing"):
            raise DiagnosticError("preparation_invalid", "Preparation state requires explicit recover first")
        preview = prepare(b, selected_role)
        if not confirm:
            return dict(binding=b, preview=True, materials=preview, issues=[], note="Validate source-authoritative role materials and target execution configuration; writes ignored runtime records only. No task copies, target start/hooks or agents.")
        with source_lock(source["root"]):
            b = fresh_binding(source, task, b)
            require_identity(b, repository(source["root"]))
            if active_execution(b) or b["preparationState"] != "unprepared":
                raise DiagnosticError("preparation_changed", "Execution/preparation state changed before preparation")
            delivered = prepare(b, selected_role)
            if delivered["sourceFingerprint"] != preview["sourceFingerprint"]:
                raise DiagnosticError("material_changed", "Source role materials changed since preview; retry", role=selected_role)
            b["preparationState"] = "preparing"
            atomic_json(binding_file(source["root"], task), b)
            try:
                materials = prepare(b, selected_role)
                if materials["sourceFingerprint"] != delivered["sourceFingerprint"]:
                    raise DiagnosticError("material_changed", "Source materials changed during preparation", role=selected_role)
                require_identity(b, repository(source["root"]))
                b["preparationState"] = "ready"
                b.pop("lastError", None)
            except Exception as error:
                b["preparationState"] = "error"
                b["lastError"] = str(error)[:4096].replace("\0", "")
                raise
            finally:
                publish(b)
            return dict(binding=b, materials=materials, issues=[], note="Ready: source role materials and target execution configuration validated. No target task/start/hooks or agent dispatched.")
    if action not in ("create", "adopt"):
        raise ValueError("Unsupported worktree action")
    if active_source_execution(source, task):
        raise ValueError("Task has running/unknown source execution; stop and verify it before create/adopt")
    if b:
        require_identity(b, source)
        if path is not None and str(canonical(Path(source["root"]) / path)) != b["worktreePath"]:
            raise ValueError("Task already bound to a different path")
        if branch is not None and branch != b["branch"]:
            raise ValueError("Task already bound to a different branch")
        if base is not None and resolve_base(source["root"], base) != b["baseCommit"]:
            raise ValueError("Task already bound to a different base commit")
        if b["preparationState"] in ("error", "creating", "preparing"):
            raise ValueError("Binding requires explicit recover before reuse")
        return dict(binding=b, reused=True, note=f"Existing worktree reused after identity validation; {b['preparationState']}.")
    task_record(source["root"], task)
    root = source["root"]
    if action == "adopt":
        if not path or not os.path.lexists(Path(root) / path):
            raise ValueError("Worktree to adopt does not exist")
        destination = canonical(Path(root) / path)
    else:
        directory = worktree_directory(root)
        if contains(directory, root):
            raise ValueError("Managed directory cannot equal or contain source root")
        destination = canonical(directory / task_slug(task))
    if contains(destination, root):
        raise ValueError("Destination cannot equal the source or contain it")
    if any(contains(directory, destination) for directory in (source["commonDir"], Path(root) / ".trellis", Path(root) / ".pi")):
        raise ValueError("Worktree destination cannot be inside Git/Trellis/Pi metadata directories")
    row = next((r for r in source["worktrees"] if r["path"] == str(destination)), None)
    if action == "adopt":
        target = repository(destination)
        if not row or target["root"] != str(destination) or target["commonDir"] != source["commonDir"] or row["bare"] or not row["branch"]:
            raise ValueError("Adopt requires a branch-backed registered Git worktree of this repository")
        if read_marker(destination):
            raise ValueError("Destination already contains a binding marker")
        assert_destination(root, destination, [r for r in source["worktrees"] if r != row])
    else:
        assert_destination(root, destination, source["worktrees"])
        if os.path.lexists(destination):
            raise ValueError(f"Destination already exists: {destination}; nothing will be overwritten")
    branch = branch if branch is not None else row["branch"] if action == "adopt" else "trellis/" + task_slug(task)
    validate_branch(root, branch)
    if action == "adopt" and branch != row["branch"]:
        raise ValueError("Requested branch does not match existing worktree")
    if action == "create" and f"refs/heads/{branch}" in git(root, ["for-each-ref", "--format=%(refname)", f"refs/heads/{branch}"]).splitlines():
        raise ValueError(f"Branch already exists: {branch}; adopt its existing worktree explicitly")
    base_commit = resolve_base(root, base if base is not None else row["head"] if action == "adopt" else "HEAD")
    plan = dict(action=action, taskDir=task, sourceRoot=root, worktreePath=str(destination), branch=branch, baseCommit=base_commit, note="No staged, unstaged or untracked source changes are copied. Leaves unprepared; no task/agent is started.")
    require_ignored(root, runtime(root))
    if contains(root, destination):
        require_ignored(root, destination)
    if action == "adopt":
        require_ignored(destination, runtime(destination))
    if not confirm:
        return dict(plan=plan, preview=True, note="Creation preview. Repeat with --confirm only after user authorization.")
    with source_lock(root):
        if active_source_execution(source, task):
            raise ValueError("Task has running/unknown source execution; cannot create/adopt")
        if read_binding(root, task):
            raise ValueError("Task was bound by another operation; query status and retry")
        task_record(root, task)
        if canonical(destination) != destination:
            raise ValueError("Destination parent changed through a symlink; inspect and retry")
        require_ignored(root, runtime(root))
        if contains(root, destination):
            require_ignored(root, destination)
        fresh = repository(root)
        if action == "create":
            assert_destination(root, destination, fresh["worktrees"])
            if os.path.lexists(destination):
                raise ValueError("Destination appeared before creation; refusing to overwrite")
        elif not any(r["path"] == str(destination) and r["branch"] == branch for r in fresh["worktrees"]):
            raise ValueError("Worktree changed before adoption")
        id = str(uuid.uuid4())
        b = dict(version=2, bindingId=id, taskDir=task, sourceRoot=root, worktreePath=str(destination), repositoryIdentity=source["commonDir"], branch=branch, baseCommit=base_commit, contextId="pi-wt-" + id, preparationState="creating", createdAt=now())
        atomic_json(binding_file(root, task), b)
        try:
            if action == "create":
                destination.parent.mkdir(parents=True, exist_ok=True)
                git(root, ["worktree", "add", "-b", branch, "--", str(destination), base_commit])
            target = repository(destination)
            actual = next((r for r in target["worktrees"] if r["path"] == str(destination)), None)
            if target["root"] != str(destination) or target["commonDir"] != source["commonDir"] or not actual or actual["branch"] != branch:
                raise ValueError("Created/adopted worktree identity does not match plan")
            if action == "create" and actual["head"] != base_commit:
                raise ValueError("Created worktree is not at the pinned base commit")
            require_ignored(destination, runtime(destination))
            if read_marker(destination):
                raise ValueError("Target marker appeared during creation/adoption")
            b["preparationState"] = "unprepared"
            atomic_json(marker_file(destination), b)
            atomic_json(binding_file(root, task), b)
        except Exception as error:
            b["preparationState"] = "error"
            b["lastError"] = str(error)
            atomic_json(binding_file(root, task), b)
            raise ValueError(f"{error}. Directory/branch and error record were retained; no cleanup was attempted.") from error
        return dict(plan=plan, binding=b, note="Directory created/adopted, not prepared. Use prepare, then trellis_dispatch.")
