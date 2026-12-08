import json
import os
import re
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import build_pr_previews as previews


class PreviewTests(unittest.TestCase):
    def test_only_same_repository_prs(self):
        def pr(number, repo):
            return {"number": number, "head": {"repo": {"full_name": repo}, "sha": "a" * 40}}
        with patch.object(previews, "command", return_value=json.dumps([[pr(1, "me/site"), pr(2, "fork/site")], [pr(3, "me/site")]]).encode()):
            self.assertEqual(previews.list_open_prs("me/site"), [(1, "a" * 40), (3, "a" * 40)])

    def test_window_and_worklet_script_dependencies_are_publishable(self):
        # A new JS dependency can pass unit tests while being silently
        # omitted from the trusted Pages preview and production copy.
        root = Path(__file__).resolve().parent.parent
        for filename in ("index.html", "background-sound.js", "background-processor.js"):
            source = (root / filename).read_text()
            for url in re.findall(r"""(?:src=["']|import\s*\(?["']|addModule\(["'])(\./[^"'?]+\.js)(?:\?[^"']*)?["']""", source):
                path = url.removeprefix("./")
                with self.subTest(filename=filename, path=path):
                    self.assertTrue((root / path).is_file())
                    self.assertTrue(previews.allowed(path), f"Preview excludes {path}")
        # Production copies background-*.js using the existing workflow.
        self.assertIn(root / "background-telescope-math.js", root.glob("background-*.js"))

    def test_snapshot_keeps_main_untouched_and_regenerates_manifest(self):
        previous = Path.cwd()
        with tempfile.TemporaryDirectory() as directory:
            repo = Path(directory)
            try:
                os.chdir(repo)
                subprocess.run(["git", "init", "-q"], check=True)
                for name in previews.REQUIRED:
                    Path(name).write_text("PR version")
                Path("background-telescope-math.js").write_text("shared telescope projection")
                Path("audio/long").mkdir(parents=True)
                Path("audio/short").mkdir()
                Path("audio/long/new sound.flac").write_bytes(b"flac")
                Path("vendor").mkdir()
                Path("vendor/library.js").write_text("library")
                Path("untrusted.py").write_text("raise RuntimeError('must not run')")
                subprocess.run(["git", "add", "."], check=True)
                subprocess.run(["git", "-c", "user.email=test@example.org", "-c", "user.name=Test", "commit", "-qm", "fixture"], check=True)
                sha = subprocess.check_output(["git", "rev-parse", "HEAD"]).decode().strip()
                site = repo / "site"
                (site / "previews").mkdir(parents=True)
                (site / "index.html").write_text("Production version")
                (site / "satellites.csv").write_text("latest shared data")
                dest = site / "previews/pr-1"
                size = previews.build_snapshot(sha, dest, site / "satellites.csv", 10 * 1024 * 1024)
                self.assertGreater(size, 0)
                self.assertEqual((site / "index.html").read_text(), "Production version")
                self.assertEqual((dest / "index.html").read_text(), "PR version")
                self.assertEqual((dest / "satellites.csv").read_text(), "latest shared data")
                self.assertEqual(json.loads((dest / "audio/manifest.json").read_text())["long"], ["./audio/long/new%20sound.flac"])
                self.assertFalse((dest / "untrusted.py").exists())
                self.assertEqual((dest / "background-telescope-math.js").read_text(), "shared telescope projection")

                # Remove closed PRs on the next deployment.
                with patch.object(previews, "list_open_prs", return_value=[]):
                    previews.publish(site, "me/site")
                self.assertFalse(dest.exists())
                self.assertEqual((site / "index.html").read_text(), "Production version")

                Path("audio/linked.flac").symlink_to("../index.html")
                subprocess.run(["git", "add", "audio/linked.flac"], check=True)
                subprocess.run(["git", "-c", "user.email=test@example.org", "-c", "user.name=Test", "commit", "-qm", "symlink"], check=True)
                sha = subprocess.check_output(["git", "rev-parse", "HEAD"]).decode().strip()
                with self.assertRaises(ValueError):
                    previews.build_snapshot(sha, dest, site / "satellites.csv", 10 * 1024 * 1024)
                self.assertFalse(dest.exists())
            finally:
                os.chdir(previous)


if __name__ == "__main__":
    unittest.main()
