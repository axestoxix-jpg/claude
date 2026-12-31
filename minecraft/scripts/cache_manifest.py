#!/usr/bin/env python3
"""Create and verify a manifest for cached Minecraft runtime data."""
from __future__ import annotations

import argparse
import hashlib
import json
import pathlib
import sys

MANIFEST = ".cache-manifest.json"
BLOCK = 64 * 1024


def fingerprint(path: pathlib.Path) -> dict:
    size = path.stat().st_size
    digest = hashlib.sha256()
    digest.update(str(size).encode("ascii"))
    with path.open("rb") as stream:
        if size <= BLOCK * 2:
            for block in iter(lambda: stream.read(1024 * 1024), b""):
                digest.update(block)
        else:
            digest.update(stream.read(BLOCK))
            stream.seek(max(0, size - BLOCK))
            digest.update(stream.read(BLOCK))
    return {"size": size, "sha256_fingerprint": digest.hexdigest()}


def collect(root: pathlib.Path) -> dict:
    entries = {}
    for path in sorted(root.rglob("*")):
        if path.is_file() and path.name != MANIFEST and not path.is_symlink():
            entries[path.relative_to(root).as_posix()] = fingerprint(path)
    return {"schema": 1, "method": "sha256-full-small-first-last-64k-large", "files": entries}


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("mode", choices=("verify", "create"))
    parser.add_argument("--root", type=pathlib.Path, required=True)
    args = parser.parse_args()
    root = args.root
    root.mkdir(parents=True, exist_ok=True)
    manifest = root / MANIFEST

    if args.mode == "create":
        temp = manifest.with_suffix(".tmp")
        temp.write_text(json.dumps(collect(root), indent=2, sort_keys=True) + "\n", encoding="utf-8")
        temp.replace(manifest)
        print("Cache integrity manifest created.")
        return 0

    if not manifest.exists():
        print("No prior manifest found (first run or legacy cache); continuing.")
        return 0
    try:
        saved = json.loads(manifest.read_text(encoding="utf-8"))
        if saved.get("schema") != 1 or not isinstance(saved.get("files"), dict):
            raise ValueError("manifest format is invalid")
        errors = []
        base = root.resolve()
        for relative, expected in saved["files"].items():
            candidate = (root / relative).resolve()
            if base not in candidate.parents:
                errors.append(f"Unsafe path: {relative}")
            elif not candidate.is_file():
                errors.append(f"Missing file: {relative}")
            elif fingerprint(candidate) != expected:
                errors.append(f"Fingerprint mismatch: {relative}")
        if errors:
            for error in errors[:25]:
                print("CACHE ERROR: " + error, file=sys.stderr)
            print(f"Cache verification failed: {len(errors)} error(s).", file=sys.stderr)
            return 1
        print(f"Cache verification passed for {len(saved['files'])} file(s).")
        return 0
    except (OSError, ValueError, json.JSONDecodeError) as exc:
        print(f"Cache manifest could not be verified: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
