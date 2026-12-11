import hashlib
import json
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from generate_audio_manifest import generate_manifest


class PCMManifestTests(unittest.TestCase):
    def test_pcm_revisions_track_replacements_and_removals_without_changing_manifest(self):
        with tempfile.TemporaryDirectory() as tmp:
            audio = Path(tmp)
            (audio / 'long').mkdir()
            (audio / 'short').mkdir()
            source = audio / 'long' / '音 #.flac'
            source.write_bytes(b'first')
            url = './audio/long/%E9%9F%B3%20%23.flac'
            self.assertEqual(generate_manifest(audio), {'long': [url], 'short': []})
            revisions = lambda: json.loads((audio / 'pcm-revisions.json').read_text())
            self.assertEqual(revisions(), {url: hashlib.sha256(b'first').hexdigest()})
            source.write_bytes(b'new')
            generate_manifest(audio)
            self.assertEqual(revisions(), {url: hashlib.sha256(b'new').hexdigest()})
            source.unlink()
            generate_manifest(audio)
            self.assertEqual(revisions(), {})


if __name__ == '__main__':
    unittest.main()
