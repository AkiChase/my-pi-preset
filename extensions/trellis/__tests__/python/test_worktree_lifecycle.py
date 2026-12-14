import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

RUNTIME = Path(__file__).resolve().parents[2] / "runtime"


class WorktreeLifecycleTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.base = Path(self.temp.name).resolve()
        self.remote = self.base / "origin.git"
        self.root = self.base / "main"
        self.remote.mkdir()
        self.root.mkdir()
        self.git(self.remote, "init", "--bare", "-q")
        self.git(self.remote, "symbolic-ref", "HEAD", "refs/heads/main")
        self.git(self.root, "init", "-q", "-b", "main")
        self.git(self.root, "config", "user.name", "Fixture")
        self.git(self.root, "config", "user.email", "fixture@example.invalid")
        self.git(self.root, "config", "commit.gpgsign", "false")
        self.git(self.root, "remote", "add", "origin", str(self.remote))
        shutil.copytree(RUNTIME, self.root / ".trellis/scripts")
        self.put(".gitignore", ".trellis/.runtime/\n.trellis/.developer\n.worktree/\n")
        self.put(".trellis/config.yaml", "archive_auto_commit: true\nworktree:\n  dir: .worktree\n  post_create: []\n")
        self.put(".trellis/workflow.md", "# Fixture workflow\n")
        self.put(".trellis/spec/index.md", "# Fixture specs\n")
        self.git(self.root, "add", ".")
        self.git(self.root, "commit", "-qm", "baseline")
        self.git(self.root, "push", "-q", "-u", "origin", "main")
        self.git(self.root, "remote", "set-head", "origin", "-a")

    def put(self, path, data, root=None):
        file = (root or self.root) / path
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(data, encoding="utf-8")

    def git(self, cwd, *args, check=True):
        result = subprocess.run(
            ["git", "-C", str(cwd), *args],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
        )
        if check and result.returncode != 0:
            self.fail(f"git {' '.join(args)} failed ({result.returncode}): {result.stderr}")
        return result

    def env(self, **extra):
        env = {key: value for key, value in os.environ.items() if not key.startswith("GIT_")}
        env.update(PYTHONDONTWRITEBYTECODE="1", TRELLIS_DEVELOPER="Fixture", GIT_OPTIONAL_LOCKS="0")
        env.update(extra)
        return env

    def run_cli(self, *args, cwd=None, check=True):
        result = subprocess.run(
            [sys.executable, "-B", str((cwd or self.root) / ".trellis/scripts/worktree.py"), *args],
            cwd=cwd or self.root,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            env=self.env(),
        )
        if check and result.returncode != 0:
            self.fail(f"worktree.py {' '.join(args)} failed ({result.returncode}): {result.stderr}\n{result.stdout}")
        return result

    def run_task(self, cwd, *args, context="fixture", check=True):
        result = subprocess.run(
            [sys.executable, "-B", str(cwd / ".trellis/scripts/task.py"), *args],
            cwd=cwd,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            env=self.env(TRELLIS_CONTEXT_ID=context),
        )
        if check and result.returncode != 0:
            self.fail(f"task.py {' '.join(args)} failed ({result.returncode}): {result.stderr}\n{result.stdout}")
        return result

    def config(self, commands):
        lines = ["archive_auto_commit: true", "worktree:", "  dir: .worktree", "  post_create:"]
        lines.extend(f"    - {command}" for command in commands)
        self.put(".trellis/config.yaml", "\n".join(lines) + "\n")
        self.git(self.root, "add", ".trellis/config.yaml")
        self.git(self.root, "commit", "-qm", "configure worktree")
        self.git(self.root, "push", "-q", "origin", "main")

    def create_manual(self, branch, path=None, track=False):
        target = Path(path or (self.root / ".worktree" / branch.replace("/", "-")))
        args = ["worktree", "add"]
        if track:
            args.append("--track")
        args.extend(["-b", branch, str(target), "origin/main"])
        self.git(self.root, *args)
        return target

    def test_create_defaults_to_origin_main_no_track_and_runs_commands_with_env(self):
        self.config([
            "printf '%s\\n' \"$WORKTREE_PATH\" \"$MAIN_WORKTREE_PATH\" \"$BRANCH\" \"$BASE_REF\" > init-env.txt",
            "printf 'first\\n' > init-order.txt",
            "printf 'second\\n' >> init-order.txt",
        ])
        self.put(".trellis/.runtime/pi-trellis/source-executions/keep.json", "{}\n")
        preview = self.run_cli("create", "--branch", "feat/login", "--json")
        plan = json.loads(preview.stdout)
        self.assertTrue(plan["preview"])
        self.assertEqual(plan["baseRef"], "origin/main")
        self.assertEqual(plan["baseCommit"], self.git(self.root, "rev-parse", "origin/main").stdout.strip())
        self.assertEqual(plan["worktreePath"], str(self.root / ".worktree/feat-login"))
        self.assertFalse((self.root / ".worktree/feat-login").exists())
        self.assertEqual(self.git(self.root, "show-ref", "--verify", "--quiet", "refs/heads/feat/login", check=False).returncode, 1)

        created = self.run_cli("create", "--branch", "feat/login", "--confirm", "--json")
        result = json.loads(created.stdout)
        target = Path(result["worktreePath"])
        self.assertFalse(result["preview"])
        self.assertTrue(target.is_dir())
        self.assertEqual(self.git(target, "branch", "--show-current").stdout.strip(), "feat/login")
        self.assertNotEqual(self.git(target, "rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}", check=False).returncode, 0)
        self.assertEqual((target / "init-order.txt").read_text(), "first\nsecond\n")
        self.assertEqual((target / "init-env.txt").read_text().splitlines(), [str(target), str(self.root), "feat/login", "origin/main"])
        self.assertFalse((target / ".trellis/.runtime").exists())

    def test_create_optional_task_uses_default_branch_and_slug(self):
        invalid = self.run_cli("create", "--branch", "feat/no-task", "--slug", "orphan", "--confirm", "--json", check=False)
        self.assertNotEqual(invalid.returncode, 0)
        self.assertIn("--slug requires --task", invalid.stderr + invalid.stdout)
        result = json.loads(self.run_cli(
            "create", "--branch", "feat/task", "--task", "Implement task", "--slug", "implement-task", "--confirm", "--json"
        ).stdout)
        target = Path(result["worktreePath"])
        tasks = list((target / ".trellis/tasks").glob("*implement-task*"))
        self.assertEqual(len(tasks), 1)
        record = json.loads((tasks[0] / "task.json").read_text())
        self.assertEqual(record["title"], "Implement task")
        self.assertEqual(record["base_branch"], "main")
        self.assertIsNone(record["branch"])

    def test_create_missing_origin_head_requires_base_and_failed_command_retains_directory(self):
        self.git(self.root, "symbolic-ref", "--delete", "refs/remotes/origin/HEAD")
        missing = self.run_cli("create", "--branch", "feat/no-base", "--confirm", "--json", check=False)
        self.assertNotEqual(missing.returncode, 0)
        self.assertIn("--base", missing.stderr + missing.stdout)
        explicit = self.run_cli("create", "--branch", "feat/explicit", "--base", "origin/main", "--confirm", "--json")
        self.assertEqual(json.loads(explicit.stdout)["baseRef"], "origin/main")

        self.config(["exit 7"])
        failed = self.run_cli("create", "--branch", "feat/failed", "--base", "origin/main", "--confirm", "--json", check=False)
        self.assertNotEqual(failed.returncode, 0)
        self.assertIn("exit code 7", failed.stderr + failed.stdout)
        self.assertIn("worktree.py init", failed.stderr + failed.stdout)
        self.assertTrue((self.root / ".worktree/feat-failed").is_dir())
        self.assertEqual(self.git(self.root, "show-ref", "--verify", "--quiet", "refs/heads/feat/failed", check=False).returncode, 0)

    def test_init_unsets_default_upstream_and_runs_commands_for_manual_worktree(self):
        self.config(["printf '%s\\n' \"$WORKTREE_PATH\" \"$MAIN_WORKTREE_PATH\" \"$BRANCH\" \"$BASE_REF\" > init-env.txt"])
        target = self.create_manual("feat/manual", track=True)
        self.assertEqual(self.git(target, "rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}").stdout.strip(), "origin/main")
        preview = json.loads(self.run_cli("init", "--path", str(target), "--json").stdout)
        self.assertTrue(preview["preview"])
        self.assertTrue(preview["unsetUpstream"])
        self.run_cli("init", "--path", str(target), "--confirm", "--json")
        self.assertNotEqual(self.git(target, "rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}", check=False).returncode, 0)
        self.assertEqual((target / "init-env.txt").read_text().splitlines(), [str(target), str(self.root), "feat/manual", "origin/main"])
        main = self.run_cli("init", "--confirm", check=False)
        self.assertNotEqual(main.returncode, 0)
        self.assertIn("not the main worktree", main.stderr)

    def test_list_text_and_json_report_git_state_and_per_checkout_tasks(self):
        ahead = self.create_manual("feat/ahead")
        self.put("main-change.txt", "main\n")
        self.git(self.root, "add", "main-change.txt")
        self.git(self.root, "commit", "-qm", "advance main")
        self.git(self.root, "push", "-q", "origin", "main")
        main_task = self.run_task(self.root, "create", "Main task", "--description", "d", "--slug", "main-task", "--no-start").stdout.strip().splitlines()[-1]
        self.git(self.root, "add", ".trellis/tasks")
        self.git(self.root, "commit", "-qm", "main task")
        self.git(self.root, "push", "-q", "origin", "main")
        self.put("branch-change.txt", "branch\n", root=ahead)
        self.git(ahead, "add", "branch-change.txt")
        self.git(ahead, "commit", "-qm", "branch change")
        branch_task = self.run_task(ahead, "create", "Branch task", "--description", "d", "--slug", "branch-task", "--no-start").stdout.strip().splitlines()[-1]
        merged = self.create_manual("feat/merged")

        result = json.loads(self.run_cli("list", "--json").stdout)
        rows = {row["branch"]: row for row in result["worktrees"]}
        self.assertEqual(result["defaultBranch"], "main")
        self.assertTrue(rows["main"]["main"])
        self.assertTrue(rows["main"]["clean"])
        self.assertFalse(rows["feat/ahead"]["clean"])
        self.assertEqual((rows["feat/ahead"]["ahead"], rows["feat/ahead"]["behind"]), (1, 2))
        self.assertFalse(rows["feat/ahead"]["merged"])
        self.assertEqual((rows["feat/merged"]["ahead"], rows["feat/merged"]["behind"], rows["feat/merged"]["merged"]), (0, 0, True))
        self.assertIn(Path(main_task).name, [task["dir"] for task in rows["main"]["activeTasks"]])
        self.assertIn(Path(branch_task).name, [task["dir"] for task in rows["feat/ahead"]["activeTasks"]])
        self.assertTrue((merged / ".trellis").is_dir())

        text = self.run_cli("list").stdout
        self.assertIn("feat/ahead", text)
        self.assertIn("dirty", text)
        self.assertIn("ahead=1 behind=2", text)
        self.assertIn("merged=no", text)
        self.assertIn("merged=yes", text)
        self.assertIn(Path(branch_task).name, text)

    def test_remove_success_and_safety_refusals(self):
        target = self.create_manual("feat/remove")
        preview = json.loads(self.run_cli("remove", "--path", str(target), "--json").stdout)
        self.assertTrue(preview["preview"])
        self.run_cli("remove", "--path", str(target), "--delete-branch", "--confirm", "--json")
        self.assertFalse(target.exists())
        self.assertEqual(self.git(self.root, "show-ref", "--verify", "--quiet", "refs/heads/feat/remove", check=False).returncode, 1)

        dirty = self.create_manual("feat/dirty")
        self.put("untracked.txt", "dirty\n", root=dirty)
        refused = self.run_cli("remove", "--path", str(dirty), "--confirm", check=False)
        self.assertNotEqual(refused.returncode, 0)
        self.assertIn("untracked", refused.stderr)
        (dirty / "untracked.txt").unlink()
        self.run_cli("remove", "--branch", "feat/dirty", "--confirm")

        unmerged = self.create_manual("feat/unmerged")
        self.put("feature.txt", "feature\n", root=unmerged)
        self.git(unmerged, "add", "feature.txt")
        self.git(unmerged, "commit", "-qm", "feature")
        refused = self.run_cli("remove", "--path", str(unmerged), "--confirm", check=False)
        self.assertNotEqual(refused.returncode, 0)
        self.assertIn("not integrated", refused.stderr)
        self.git(self.root, "merge", "-q", "--ff-only", "feat/unmerged")
        self.git(self.root, "push", "-q", "origin", "main")
        self.run_cli("remove", "--path", str(unmerged), "--confirm")

        main = self.run_cli("remove", "--path", str(self.root), "--confirm", check=False)
        self.assertNotEqual(main.returncode, 0)
        self.assertIn("main worktree", main.stderr)
        current = self.create_manual("feat/current")
        refused = self.run_cli("remove", "--path", str(current), "--confirm", cwd=current, check=False)
        self.assertNotEqual(refused.returncode, 0)
        self.assertIn("current checkout", refused.stderr)
        self.run_cli("remove", "--path", str(current), "--confirm")

    def test_delete_branch_uses_safe_delete_and_refuses_unmerged_branch(self):
        target = self.create_manual("feat/delete-unmerged")
        self.put("feature.txt", "feature\n", root=target)
        self.git(target, "add", "feature.txt")
        self.git(target, "commit", "-qm", "feature")
        refused = self.run_cli(
            "remove", "--path", str(target), "--integrated-into", "feat/delete-unmerged", "--delete-branch", "--confirm", check=False
        )
        self.assertNotEqual(refused.returncode, 0)
        self.assertIn("branch deletion was refused", refused.stderr)
        self.assertFalse(target.exists())
        self.assertEqual(self.git(self.root, "show-ref", "--verify", "refs/heads/feat/delete-unmerged").returncode, 0)

    def test_two_worktrees_archive_child_tasks_and_merge_without_trellis_conflicts(self):
        parent = self.run_task(self.root, "create", "Parent", "--description", "d", "--slug", "parent", "--no-start").stdout.strip().splitlines()[-1]
        self.git(self.root, "add", ".trellis/tasks")
        self.git(self.root, "commit", "-qm", "parent task")
        self.git(self.root, "push", "-q", "origin", "main")
        branches = []
        for branch, title, slug in (("feat/a", "Child A", "child-a"), ("feat/b", "Child B", "child-b")):
            target = self.create_manual(branch)
            branches.append(branch)
            context = branch.replace("/", "-")
            created = self.run_task(target, "create", title, "--description", "d", "--slug", slug, "--parent", parent, "--no-start", context=context).stdout.strip().splitlines()[-1]
            self.git(target, "add", created)
            self.git(target, "commit", "-qm", f"create {slug}")
            self.run_task(target, "start", created, "--allow-empty-context", context=context)
            record_path = target / created / "task.json"
            record = json.loads(record_path.read_text())
            record["status"] = "completed"
            record_path.write_text(json.dumps(record, ensure_ascii=False, indent=2) + "\n")
            self.run_task(target, "archive", created, context=context)
            self.assertEqual(self.git(target, "status", "--porcelain").stdout, "")
        for branch in branches:
            merged = self.git(self.root, "merge", "--no-edit", branch, check=False)
            self.assertEqual(merged.returncode, 0, merged.stderr)
            self.assertNotIn("CONFLICT", merged.stdout + merged.stderr)
        self.assertEqual(self.git(self.root, "status", "--porcelain").stdout, "")
        archived = list((self.root / ".trellis/tasks/archive").glob("*/*child-*"))
        self.assertEqual(len(archived), 2)
        self.assertTrue((self.root / parent / "task.json").is_file())

    def test_remove_blocks_active_or_unsafe_source_executions_and_allows_stale_pid(self):
        target = self.create_manual("feat/active-exec")
        exec_dir = target / ".trellis/.runtime/pi-trellis/source-executions/taskhash"
        exec_dir.mkdir(parents=True)
        record_path = exec_dir / "req-1.json"
        record_path.write_text(json.dumps({
            "version": 1,
            "mode": "source",
            "requestId": "req-1",
            "role": "trellis-implement",
            "state": "running",
            "ownerPid": os.getpid(),
            "ownerToken": "tok",
            "taskDir": ".trellis/tasks/01-demo",
            "createdAt": "2026-01-01T00:00:00Z",
        }), encoding="utf-8")

        preview_blocked = self.run_cli("remove", "--path", str(target), check=False)
        self.assertNotEqual(preview_blocked.returncode, 0)
        self.assertIn("active source execution", preview_blocked.stderr)

        confirm_blocked = self.run_cli("remove", "--path", str(target), "--confirm", check=False)
        self.assertNotEqual(confirm_blocked.returncode, 0)
        self.assertIn("active source execution", confirm_blocked.stderr)
        self.assertTrue(target.exists())

        # Malformed record is conservatively blocked.
        record_path.write_text("{broken", encoding="utf-8")
        malformed_blocked = self.run_cli("remove", "--path", str(target), "--confirm", check=False)
        self.assertNotEqual(malformed_blocked.returncode, 0)
        self.assertIn("Unreadable source execution record", malformed_blocked.stderr)

        # Dead/stale ownerPid does not permanently block removal.
        record_path.write_text(json.dumps({
            "version": 1,
            "mode": "source",
            "requestId": "req-1",
            "role": "trellis-implement",
            "state": "running",
            "ownerPid": 99999999,
            "ownerToken": "tok",
            "taskDir": ".trellis/tasks/01-demo",
            "createdAt": "2026-01-01T00:00:00Z",
        }), encoding="utf-8")
        self.run_cli("remove", "--path", str(target), "--delete-branch", "--confirm")
        self.assertFalse(target.exists())


if __name__ == "__main__":
    unittest.main()
