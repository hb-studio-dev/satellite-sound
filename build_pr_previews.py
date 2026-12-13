"""Publish same-repository PR snapshots alongside (never over) the main site.

Run only from trusted main. PR files are read as Git blobs, never checked out
or executed. Builds always regenerate the list, so closed PRs disappear.
"""
import argparse
import json
import os
import re
import shutil
import subprocess
import tempfile
from pathlib import Path, PurePosixPath

from generate_audio_manifest import generate_manifest

REQUIRED = {
    "index.html", "config.json", "sound-config.js", "sound.js", "compass.js",
    "background-dsp.js", "background-processor.js", "background-sound.js",
}
MAX_SITE_BYTES = 900 * 1024 * 1024  # Keep headroom under the Pages 1 GB limit.


def command(*args):
    return subprocess.check_output(args)


def list_open_prs(repository):
    raw = command(
        "gh", "api", "--paginate", "--slurp",
        f"repos/{repository}/pulls?state=open&base=main&per_page=100",
    )
    prs = []
    for page in json.loads(raw):
        for pr in page:
            head = pr["head"]
            # Fork PRs are not trusted to publish executable JS on our origin.
            if (head.get("repo") or {}).get("full_name") != repository:
                continue
            number, sha = pr["number"], head["sha"]
            if isinstance(number, int) and number > 0 and re.fullmatch(r"[0-9a-f]{40}", sha):
                prs.append((number, sha))
    return sorted(set(prs))


def allowed(path):
    return (path in REQUIRED or path in {"permission-help.js", "favicon.png"}
            or re.fullmatch(r"background-[^/]+\.js", path)
            or path.startswith(("audio/", "vendor/")))


def get_files(sha):
    if not re.fullmatch(r"[0-9a-f]{40}", sha):
        raise ValueError("Invalid commit SHA")
    files = []
    for item in command("git", "ls-tree", "-r", "-l", "-z", "--full-tree", sha).split(b"\0"):
        if not item:
            continue
        header, raw_path = item.split(b"\t", 1)
        path = raw_path.decode("utf-8")
        if not allowed(path):
            continue
        mode, kind, blob, size = header.decode("ascii").split()
        # Never follow symlinks, submodules or non-regular Git entries.
        if mode not in ("100644", "100755") or kind != "blob":
            raise ValueError("Non-regular preview asset")
        if any(part in ("", ".", "..") for part in path.split("/")) or PurePosixPath(path).is_absolute():
            raise ValueError("Unsafe preview path")
        files.append((path, blob, int(size)))
    paths = {item[0] for item in files}
    if not REQUIRED <= paths or not any(p.startswith("audio/") for p in paths) or not any(p.startswith("vendor/") for p in paths):
        raise ValueError("Missing necessary static site assets")
    return files


def build_snapshot(sha, destination, shared_csv, budget):
    files = get_files(sha)
    csv_size = shared_csv.stat().st_size if shared_csv.is_file() else 0
    # Generated manifest is small, but reserve space for it as well.
    total = sum(size for _, _, size in files) + csv_size + 1024 * 1024
    if total > budget:
        raise ValueError("Preview would exceed the GitHub Pages size budget")

    # Build in a temporary sibling and move into place only on success.
    with tempfile.TemporaryDirectory(dir=destination.parent) as temp:
        snapshot = Path(temp) / "site"
        snapshot.mkdir()
        for path, blob, _ in files:
            target = snapshot / path
            target.parent.mkdir(parents=True, exist_ok=True)
            with target.open("wb") as output:
                subprocess.run(["git", "cat-file", "blob", blob], stdout=output, check=True)
        # Use the trusted main generator, not the PR's Python code.
        generate_manifest(snapshot / "audio")
        # Orbital data is shared and kept current by the main deployment.
        if shared_csv.is_file():
            shutil.copy2(shared_csv, snapshot / "satellites.csv")
        actual = sum(p.stat().st_size for p in snapshot.rglob("*") if p.is_file())
        if actual > budget:
            raise ValueError("Preview exceeds the GitHub Pages size budget")
        snapshot.rename(destination)
    return actual


def publish(site, repository):
    previews = site / "previews"
    if previews.exists():
        shutil.rmtree(previews)
    previews.mkdir()
    budget = MAX_SITE_BYTES - sum(p.stat().st_size for p in site.rglob("*") if p.is_file())
    published = []
    for number, sha in list_open_prs(repository):
        try:
            # The PR can change between API listing and fetch; reject a stale
            # snapshot. The next synchronize event will rebuild against the new SHA.
            subprocess.run(
                ["git", "fetch", "--no-tags", "--depth=1", "origin", f"refs/pull/{number}/head"],
                check=True,
            )
            fetched = command("git", "rev-parse", "FETCH_HEAD").decode().strip()
            if fetched != sha:
                raise ValueError("PR changed during build; waiting for next update")
            budget -= build_snapshot(sha, previews / f"pr-{number}", site / "satellites.csv", budget)
            published.append((number, sha))
        except (subprocess.CalledProcessError, ValueError, OSError) as exc:
            print(f"::warning::Preview PR #{number} skipped: {exc}")

    rows = "\n".join(
        f'<li><a href="pr-{number}/">PR #{number}</a> <code>{sha[:7]}</code></li>'
        for number, sha in published
    ) or "<li>No previews available.</li>"
    (previews / "index.html").write_text(
        '<!doctype html><html lang="en"><meta charset="utf-8">'
        '<meta name="viewport" content="width=device-width,initial-scale=1">'
        '<meta name="robots" content="noindex,nofollow">'
        '<title>SATELLITONE · PR previews</title>'
        '<style>body{background:#101a26;color:#e4eef7;font:16px system-ui;max-width:42rem;margin:4rem auto;padding:1rem}'
        'a{color:#69e1ce}li{margin:.8rem 0}code{color:#a6b9cb}</style>'
        '<h1>SATELLITONE · PR previews</h1><p>Open pull requests in this repository.</p>'
        f'<ul>{rows}</ul><p><a href="../">Production site</a></p></html>',
        encoding="utf-8",
    )
    summary = os.environ.get("GITHUB_STEP_SUMMARY")
    if summary:
        with open(summary, "a", encoding="utf-8") as output:
            output.write("\n## SATELLITONE PR previews\n")
            for number, sha in published:
                output.write(f"- PR #{number}: `previews/pr-{number}/` (`{sha[:7]}`)\n")
    print(f"Published {len(published)} preview(s)")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("site", type=Path)
    args = parser.parse_args()
    publish(args.site.resolve(), os.environ["PREVIEW_REPOSITORY"])
