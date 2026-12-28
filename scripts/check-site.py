"""Validate PWA assets and optionally stage the GitHub Pages artifact."""

import argparse
import json
import re
import shutil
import struct
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import urlsplit


ROOT = Path(__file__).resolve().parents[1]
ENTRY = Path("index.html")
WORKER = Path("sw.js")
LICENSE_FILES = {
    Path("LICENSE"),
    Path("licenses/print_tool/LICENSE"),
    Path("licenses/print_tool/NOTICE"),
}


class PageAssets(HTMLParser):
    def __init__(self):
        super().__init__()
        self.paths = set()
        self.manifest = None

    def handle_starttag(self, tag, attrs):
        attributes = dict(attrs)
        if tag == "link":
            reference = attributes.get("href")
        elif tag in {"script", "img"}:
            reference = attributes.get("src")
        else:
            return
        if not reference:
            return
        url = urlsplit(reference)
        if url.scheme or url.netloc or not url.path:
            return
        path = Path(url.path)
        self.paths.add(path)
        if tag == "link" and attributes.get("rel") == "manifest":
            self.manifest = path


def site_files():
    page = PageAssets()
    page.feed((ROOT / ENTRY).read_text(encoding="utf-8"))
    if page.manifest is None:
        raise ValueError("index.html has no web app manifest")
    manifest = json.loads((ROOT / page.manifest).read_text(encoding="utf-8"))

    worker = (ROOT / WORKER).read_text(encoding="utf-8")
    shell = re.search(r"const APP_SHELL = (\[.*?\]);", worker, re.DOTALL)
    if shell is None:
        raise ValueError("Service worker has no APP_SHELL list")
    cached = {Path(url) for url in json.loads(re.sub(r",\s*\]", "]", shell[1])) if url != "./"}

    required = page.paths | {ENTRY} | LICENSE_FILES
    for icon in manifest["icons"]:
        icon_path = page.manifest.parent / icon["src"]
        required.add(icon_path)
        if icon["type"] == "image/png":
            with (ROOT / icon_path).open("rb") as source:
                header = source.read(24)
            if len(header) != 24 or header[:8] != b"\x89PNG\r\n\x1a\n" or header[12:16] != b"IHDR":
                raise ValueError(f"Invalid PNG icon: {icon_path}")
            width, height = struct.unpack(">II", header[16:24])
            if f"{width}x{height}" not in icon["sizes"].split():
                raise ValueError(f"Incorrect manifest icon size: {icon_path}")

    missing = required - cached
    if missing:
        paths = ", ".join(map(str, sorted(missing)))
        raise ValueError(f"Page assets missing from the offline cache: {paths}")

    files = cached | {WORKER}
    for path in files:
        source = ROOT / path
        if path.is_absolute() or ".." in path.parts or source.resolve() != source or not source.is_file():
            raise ValueError(f"Missing or unsafe site asset: {path}")

    return files


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--stage", type=Path)
    args = parser.parse_args()
    files = site_files()
    if args.stage:
        args.stage.mkdir(parents=True)
        for path in sorted(files):
            target = args.stage / path
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(ROOT / path, target)
    print(f"Verified {len(files)} deployable files.")


if __name__ == "__main__":
    main()
