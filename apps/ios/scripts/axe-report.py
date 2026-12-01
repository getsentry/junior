#!/usr/bin/env python3
"""Spike: capture the shell `#Preview`s with `axe preview report`.

Installs a pinned axe release, adds a throwaway simulator to axe's own device
set (JUNIOR_IOS_DEVICE picks the model, as in `sim.sh`), writes an HTML report
with PNGs to the output directory, and removes the simulator. axe boots a
simulator of its own set headlessly while it builds the app, and its
xcodebuild uses the same compilation cache settings as xcbuild.sh.

Usage: axe-report.py <output-dir>
"""

import hashlib
import json
import os
import subprocess
import sys
import tempfile
import urllib.request
from pathlib import Path

AXE_VERSION = "v0.0.15"
AXE_BINARY = "axe-darwin-arm64"
# From checksums.txt of the release. Pinned, so a cached binary is checked
# without a download.
AXE_SHA256 = "98c55eaf65321a2223f4b5e73041786709d4558c67df3462ec052d104e57f610"
PREVIEWS = "Junior/Previews/ShellPreviews.swift"
# axe waits this long after launch before it captures, so `.task` loads finish.
WAIT = "15s"

IOS_DIR = Path(__file__).resolve().parent.parent
DEFAULT_DEVICE = "com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro"
# axe keeps its binary and helper tools under AXE_CACHE. The spike workflow
# caches those and COMPILATION_CAS between runs.
AXE_CACHE = Path.home() / "Library/Caches/axe"
COMPILATION_CAS = IOS_DIR / ".build.noindex/axe-compilation-cache"


def download(url: str) -> bytes:
    with urllib.request.urlopen(url, timeout=120) as response:
        return response.read()


def install_axe() -> Path:
    path = AXE_CACHE / "bin" / AXE_VERSION / "axe"
    if not path.exists() or hashlib.sha256(path.read_bytes()).hexdigest() != AXE_SHA256:
        binary = download(f"https://github.com/k-kohey/axe/releases/download/{AXE_VERSION}/{AXE_BINARY}")
        if hashlib.sha256(binary).hexdigest() != AXE_SHA256:
            sys.exit(f"{AXE_BINARY} does not match its checksum")
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(binary)
        path.chmod(0o755)
    return path


def compilation_cache_xcconfig() -> Path:
    """Build settings that give axe's xcodebuild the content-addressed compilation cache of xcbuild.sh."""
    COMPILATION_CAS.mkdir(parents=True, exist_ok=True)
    path = Path(tempfile.mkdtemp()) / "compilation-cache.xcconfig"
    path.write_text(
        "COMPILATION_CACHE_ENABLE_CACHING = YES\n"
        f"COMPILATION_CACHE_CAS_PATH = {COMPILATION_CAS}\n"
        "SWIFT_ENABLE_PREFIX_MAPPING = YES\n"
        "CLANG_ENABLE_PREFIX_MAPPING = YES\n"
    )
    return path


def simctl_json(*args: str) -> dict:
    out = subprocess.run(["xcrun", "simctl", "list", *args, "-j"], check=True, stdout=subprocess.PIPE)
    return json.loads(out.stdout)


def device_spec() -> tuple[str, str]:
    """The device type and newest iOS runtime for JUNIOR_IOS_DEVICE, a name or an identifier."""
    wanted = os.environ.get("JUNIOR_IOS_DEVICE") or DEFAULT_DEVICE
    types = simctl_json("devicetypes")["devicetypes"]
    device_type = next((t["identifier"] for t in types if wanted in (t["identifier"], t["name"])), None)
    if device_type is None:
        sys.exit(f"no simulator device type is named {wanted}")
    runtimes = [
        r
        for r in simctl_json("runtimes")["runtimes"]
        if r["platform"] == "iOS"
        and r["isAvailable"]
        and any(t["identifier"] == device_type for t in r["supportedDeviceTypes"])
    ]
    if not runtimes:
        sys.exit(f"no available iOS runtime supports {device_type}")
    newest = max(runtimes, key=lambda r: [int(part) for part in r["version"].split(".")])
    return device_type, newest["identifier"]


def main() -> None:
    if len(sys.argv) != 2:
        sys.exit("usage: axe-report.py <output-dir>")
    output = Path(sys.argv[1]).resolve()

    axe = install_axe()
    subprocess.run(["xcodegen", "generate", "--quiet"], cwd=IOS_DIR, check=True)
    device_type, runtime = device_spec()
    added = subprocess.run(
        [str(axe), "preview", "simulator", "add", "--device-type", device_type, "--runtime", runtime, "--json"],
        check=True,
        stdout=subprocess.PIPE,
    )
    udid = json.loads(added.stdout)["udid"]
    try:
        subprocess.run(
            [
                str(axe), "--verbose", "preview", "report",
                "--project", "Junior.xcodeproj",
                "--scheme", "Junior",
                "--configuration", "Debug",
                "--device", udid,
                "--format", "html",
                "--wait", WAIT,
                "-o", str(output),
                PREVIEWS,
            ],
            cwd=IOS_DIR,
            check=True,
            env={**os.environ, "XCODE_XCCONFIG_FILE": str(compilation_cache_xcconfig())},
        )
    finally:
        subprocess.run([str(axe), "preview", "simulator", "remove", udid], check=True)


if __name__ == "__main__":
    main()
