import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from generate_audio_manifest import generate_manifest


class AudioManifestTests(unittest.TestCase):
    def test_add_remove_and_replace(self):
        with tempfile.TemporaryDirectory() as tmp:
            audio = Path(tmp)
            (audio / "long").mkdir()
            (audio / "short").mkdir()
            (audio / "long" / "01.flac").write_bytes(b"first")
            (audio / "short" / "02.FLAC").write_bytes(b"short")
            (audio / "long" / "ignore.txt").touch()
            (audio / "manifest.json").write_text("{}")
            self.assertEqual(generate_manifest(audio), {
                "long": ["./audio/long/01.flac"],
                "short": ["./audio/short/02.FLAC"],
            })

            (audio / "long" / "01.flac").write_bytes(b"replacement")
            (audio / "long" / "new # sound.flac").touch()
            (audio / "short" / "02.FLAC").unlink()
            (audio / "short").rmdir()  # git omits empty directories
            expected = {
                "long": ["./audio/long/01.flac", "./audio/long/new%20%23%20sound.flac"],
                "short": [],
            }
            self.assertEqual(generate_manifest(audio), expected)
            self.assertEqual(json.loads((audio / "manifest.json").read_text()), expected)
            self.assertEqual((audio / "long" / "01.flac").read_bytes(), b"replacement")

    def test_nested_paths_and_unicode(self):
        with tempfile.TemporaryDirectory() as tmp:
            audio = Path(tmp)
            (audio / "short" / "folder").mkdir(parents=True)
            (audio / "short" / "folder" / "音.flac").touch()
            (audio / "short" / "directory.flac").mkdir()
            self.assertEqual(generate_manifest(audio), {
                "long": [],
                "short": ["./audio/short/folder/%E9%9F%B3.flac"],
            })


if __name__ == "__main__":
    unittest.main()
