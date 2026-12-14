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
from common import config
from common.trellis_config import parse_simple_yaml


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

    def test_config_reference_block_is_parse_and_getter_neutral(self):
        block = (Path(__file__).resolve().parents[2] / "resources/templates/config-reference-block.yaml").read_text()
        plain = '''archive_auto_commit: false
session_auto_commit: false
protect_default_branch: true
protected_branches:
  - release/*
hooks:
  after_start:
    - echo started
packages:
  frontend:
    path: packages/frontend
    type: submodule
    git: true
default_package: frontend
session:
  spec_scope:
    - frontend
'''
        self.assertEqual(parse_simple_yaml(plain + "\n" + block), parse_simple_yaml(plain))
        getters = (
            config.get_session_auto_commit, config.get_protect_default_branch,
            config.get_protected_branches, config.get_default_package,
            config.get_packages, config.get_spec_scope, config.get_worktree_config,
        )
        for text in (plain, plain + "\n" + block):
            snapshot = parse_simple_yaml(text)
            values = [getter(self.root, snapshot=snapshot) for getter in getters]
            if text == plain:
                expected = values
            else:
                self.assertEqual(values, expected)
        self.assertEqual(
            [config.get_hooks(event, self.root, snapshot=parse_simple_yaml(plain)) for event in
             ("after_create", "after_start", "after_deactivate", "after_archive")],
            [config.get_hooks(event, self.root, snapshot=parse_simple_yaml(plain + "\n" + block)) for event in
             ("after_create", "after_start", "after_deactivate", "after_archive")],
        )

    def test_worktree_config_defaults_and_rejects_malformed_lifecycle_commands(self):
        self.assertEqual(config.get_worktree_config(self.root, snapshot={}), {"dir": ".worktree", "post_create": []})
        self.assertEqual(parse_simple_yaml("worktree:\n  post_create: []\n"), {"worktree": {"post_create": []}})
        self.assertEqual(config.get_worktree_config(self.root, snapshot={"worktree": {"dir": "/tmp/trees", "post_create": ["echo ready"]}}), {"dir": "/tmp/trees", "post_create": ["echo ready"]})
        for section in ("bad", {"dir": ""}, {"post_create": "echo bad"}, {"post_create": [""]}, {"post_create": ["echo bad\0"]}):
            with self.subTest(section=section), self.assertRaises(ValueError):
                config.get_worktree_config(self.root, snapshot={"worktree": section})

    def test_archive_auto_commit_precedes_legacy_alias(self):
        self.assertTrue(config.get_session_auto_commit(self.root, snapshot={}))
        self.assertFalse(config.get_session_auto_commit(self.root, snapshot={"session_auto_commit": "false"}))
        self.assertTrue(config.get_session_auto_commit(self.root, snapshot={"session_auto_commit": False, "archive_auto_commit": True}))
        self.assertFalse(hasattr(config, "get_max_journal_lines"))
        self.assertFalse(hasattr(config, "get_session_commit_message"))

    def test_codex_platform_label_never_reads_config(self):
        class UnreadableConfig(dict):
            def get(self, *args, **kwargs):
                raise AssertionError("platform resolution must not read config")

        self.assertEqual(resolve_effective_platform("codex", UnreadableConfig()), "codex-sub-agent")


if __name__ == "__main__":
    unittest.main()
