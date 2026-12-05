"""Generate a playback manifest from the FLAC files in the audio directory."""
import argparse
import json
from pathlib import Path
from urllib.parse import quote


def generate_manifest(audio_dir: Path) -> dict:
    manifest = {}
    for kind in ("long", "short"):
        files = sorted(
            path.relative_to(audio_dir)
            for path in (audio_dir / kind).rglob("*")
            if path.is_file() and path.suffix.lower() == ".flac"
        )
        manifest[kind] = [
            "./audio/" + "/".join(quote(part, safe="") for part in path.parts)
            for path in files
        ]

    (audio_dir / "manifest.json").write_text(
        json.dumps(manifest, indent=2) + "\n", encoding="utf-8"
    )
    return manifest


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "audio_dir",
        nargs="?",
        type=Path,
        default=Path(__file__).resolve().parent / "audio",
        help="Audio directory (defaults to the repository's audio/)",
    )
    args = parser.parse_args()
    manifest = generate_manifest(args.audio_dir)
    print(f"Audio manifest: {len(manifest['long'])} long, {len(manifest['short'])} short")
