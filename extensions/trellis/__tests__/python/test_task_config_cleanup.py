import argparse
import contextlib
import io
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "runtime"))
import task
from common.workflow_phase import resolve_effective_platform


class RemovedConfigCleanupTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name).resolve()
        cwd = Path.cwd()
        os.chdir(self.root)
        self.addCleanup(os.chdir, cwd)

    def test_create_without_platform_directories_writes_empty_context_manifests(self):
        args = argparse.Namespace(
            title="No platform", description="Create without platform dirs",
            assignee="Dev", slug="no-platform", priority="P2", meta=None,
            package=None, parent=None, no_start=True,
        )
        output = io.StringIO()
        with patch.object(task, "get_repo_root", return_value=self.root), \
             patch("common.task_store.run_git", return_value=(0, "main\n", "")), \
             patch("common.task_store.resolve_default_branch", return_value="main"), \
             patch.object(task, "run_task_hooks"), \
             contextlib.redirect_stdout(output), contextlib.redirect_stderr(output):
            self.assertEqual(task.cmd_create(args), 0, output.getvalue())
        created = sorted((self.root / ".trellis/tasks").glob("*-no-platform-dev"))
        self.assertEqual(len(created), 1)
        for name in ("implement.jsonl", "check.jsonl"):
            self.assertEqual((created[0] / name).read_bytes(), b"")
        self.assertFalse(any((self.root / name).exists() for name in (".pi", ".claude", ".codex")))

    def test_validate_large_referenced_file_has_no_truncation_warning(self):
        target = self.root / ".trellis/tasks/large"
        target.mkdir(parents=True)
        (target / "task.json").write_text(json.dumps({"id": "large", "status": "planning"}))
        large = target / "large.md"
        large.write_bytes(b"x" * 40000)
        for name in ("implement.jsonl", "check.jsonl"):
            (target / name).write_text(json.dumps({"file": ".trellis/tasks/large/large.md"}) + "\n")
        output = io.StringIO()
        with patch.object(task, "get_repo_root", return_value=self.root), contextlib.redirect_stdout(output):
            self.assertEqual(task.cmd_validate(argparse.Namespace(dir=str(target))), 0)
        self.assertIn("All validations passed", output.getvalue())
        self.assertNotIn("truncate", output.getvalue())
        self.assertNotIn("context_injection", output.getvalue())

    def test_removed_init_context_guidance_describes_unconditional_creation(self):
        output = io.StringIO()
        with patch.object(sys, "argv", ["task.py", "init-context"]), \
             contextlib.redirect_stderr(output):
            self.assertEqual(task.main(), 2)
        self.assertIn("every task", output.getvalue())
        self.assertNotIn("sub-agent-capable platforms", output.getvalue())

    def test_codex_platform_label_never_reads_config(self):
        class UnreadableConfig(dict):
            def get(self, *args, **kwargs):
                raise AssertionError("platform resolution must not read config")

        self.assertEqual(resolve_effective_platform("codex", UnreadableConfig()), "codex-sub-agent")


if __name__ == "__main__":
    unittest.main()
