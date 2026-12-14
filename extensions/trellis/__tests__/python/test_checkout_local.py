import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "runtime"))
from common.paths import get_developer, get_repo_root
from pi_trellis_worktree.records import cleanup_legacy, source_for


class CheckoutLocalRuntime(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name).resolve()
        self.git("init", "-q")
        (self.root / ".trellis").mkdir()
        (self.root / ".trellis/.developer").write_text("name=MainDeveloper\n")
        self.git("add", ".")
        self.git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "-qm", "fixture")
        self.linked = self.root / "linked"
        self.git("worktree", "add", "-b", "linked", str(self.linked), "HEAD")

    def git(self, *args, cwd=None):
        return subprocess.run(["git", "-C", str(cwd or self.root), *args], check=True, capture_output=True, text=True).stdout.strip()

    def test_linked_checkout_is_its_own_root_without_binding(self):
        nested = self.linked / "nested"
        nested.mkdir()
        self.assertEqual(get_repo_root(nested), self.linked)
        source, local = source_for(self.linked)
        self.assertEqual(source["root"], str(self.linked))
        self.assertIsNone(local)

    def test_developer_fallback_is_environment_then_local_then_main(self):
        with patch.dict(os.environ, {}, clear=True):
            self.assertEqual(get_developer(self.linked), "MainDeveloper")
            (self.linked / ".trellis/.developer").write_text("name=LinkedDeveloper\n")
            self.assertEqual(get_developer(self.linked), "LinkedDeveloper")
            with patch.dict(os.environ, {"TRELLIS_DEVELOPER": "EnvironmentDeveloper"}):
                self.assertEqual(get_developer(self.linked), "EnvironmentDeveloper")

    def test_cleanup_legacy_preserves_git_and_unrelated_runtime(self):
        runtime = self.linked / ".trellis/.runtime"
        records = [runtime / "worktree-marker.json", runtime / "pi-trellis/binding.json", runtime / "pi-trellis/bindings/one.json", runtime / "pi-trellis/executions/id/two.json"]
        for record in records:
            record.parent.mkdir(parents=True, exist_ok=True)
            record.write_text("{}")
        keep = runtime / "pi-trellis/source-executions/keep.json"
        keep.parent.mkdir(parents=True)
        keep.write_text("{}")
        worktrees = self.git("worktree", "list", "--porcelain", cwd=self.linked)
        preview = cleanup_legacy(self.linked)
        self.assertTrue(preview["preview"])
        self.assertEqual(len(preview["paths"]), 4)
        self.assertTrue(all(record.exists() for record in records))
        cleanup_legacy(self.linked, confirm=True)
        self.assertTrue(all(not record.exists() for record in records))
        self.assertTrue(keep.exists())
        self.assertEqual(self.git("worktree", "list", "--porcelain", cwd=self.linked), worktrees)
        self.assertEqual(self.git("rev-parse", "linked", cwd=self.linked), self.git("rev-parse", "HEAD", cwd=self.linked))


if __name__ == "__main__":
    unittest.main()
