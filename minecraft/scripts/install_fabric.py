#!/usr/bin/env python3
"""Download and validate the stable Fabric server launcher for Minecraft 1.21.11."""
from __future__ import annotations

import argparse
import json
import os
import pathlib
import tempfile
import urllib.request
import zipfile

API = "https://meta.fabricmc.net/v2"
MC_VERSION = "1.21.11"


def fetch_json(url: str):
    request = urllib.request.Request(url, headers={"User-Agent": "Nebula-Fabric-Test-Server/1.0"})
    with urllib.request.urlopen(request, timeout=30) as response:
        return json.load(response)


def download(url: str, target: pathlib.Path) -> None:
    request = urllib.request.Request(url, headers={"User-Agent": "Nebula-Fabric-Test-Server/1.0"})
    with urllib.request.urlopen(request, timeout=90) as response, target.open("wb") as out:
        while True:
            block = response.read(1024 * 1024)
            if not block:
                break
            out.write(block)
        out.flush()
        os.fsync(out.fileno())


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", type=pathlib.Path, default=pathlib.Path("minecraft/data"))
    args = parser.parse_args()
    version = os.environ.get("MINECRAFT_VERSION", MC_VERSION)
    if version != MC_VERSION:
        parser.error(f"This project is pinned to Minecraft {MC_VERSION}, not {version}.")

    try:
        loaders = fetch_json(f"{API}/versions/loader/{version}")
        installers = fetch_json(f"{API}/versions/installer")
        loader = next((x for x in loaders if x.get("loader", {}).get("stable")), None)
        installer = next((x for x in installers if x.get("stable")), None)
        if loader is None or installer is None:
            raise RuntimeError("Fabric metadata returned no stable loader/installer.")
        loader_version = loader["loader"]["version"]
        installer_version = installer["version"]
        url = f"{API}/versions/loader/{version}/{loader_version}/{installer_version}/server/jar"

        args.root.mkdir(parents=True, exist_ok=True)
        jar = args.root / "fabric-server-launcher.jar"
        metadata_file = args.root / "fabric-server.json"
        old = {}
        if metadata_file.exists():
            try:
                old = json.loads(metadata_file.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                old = {}

        valid = False
        if jar.is_file() and zipfile.is_zipfile(jar):
            try:
                with zipfile.ZipFile(jar) as archive:
                    valid = archive.testzip() is None
            except (OSError, zipfile.BadZipFile):
                valid = False

        same = (
            old.get("minecraft") == version
            and old.get("loader") == loader_version
            and old.get("installer") == installer_version
        )
        if not (valid and same):
            fd, temp_name = tempfile.mkstemp(prefix="fabric-", suffix=".jar", dir=args.root)
            os.close(fd)
            temporary = pathlib.Path(temp_name)
            try:
                download(url, temporary)
                if not zipfile.is_zipfile(temporary):
                    raise RuntimeError("Fabric download is not a valid JAR archive.")
                with zipfile.ZipFile(temporary) as archive:
                    bad = archive.testzip()
                    if bad:
                        raise RuntimeError(f"Fabric archive CRC validation failed: {bad}")
                temporary.replace(jar)
            finally:
                temporary.unlink(missing_ok=True)

        metadata = {
            "minecraft": version,
            "loader": loader_version,
            "installer": installer_version,
            "download_url": url,
        }
        metadata_file.write_text(json.dumps(metadata, indent=2) + "\n", encoding="utf-8")
        print(f"Fabric launcher verified: Minecraft {version}, loader {loader_version}, installer {installer_version}")
        return 0
    except Exception as exc:
        print(f"Fabric launcher installation failed: {exc}", file=__import__("sys").stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
