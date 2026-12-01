#!/usr/bin/env python3
"""Spike: capture the shell `#Preview`s with `axe preview report`.

Installs a pinned axe release, adds a throwaway simulator to axe's own device
set (JUNIOR_IOS_DEVICE picks the model, as in `sim.sh`), writes an HTML report
with PNGs to the output directory, and removes the simulator. axe boots a
simulator of its own set headlessly while it builds the app.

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
PREVIEWS = "Junior/Previews/ShellPreviews.swift"
# axe waits this long after launch before it captures, so `.task` loads finish.
WAIT = "15s"

IOS_DIR = Path(__file__).resolve().parent.parent
DEFAULT_DEVICE = "com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro"


def download(url: str) -> bytes:
    with urllib.request.urlopen(url, timeout=120) as response:
        return response.read()


def install_axe(bin_dir: Path) -> Path:
    base = f"https://github.com/k-kohey/axe/releases/download/{AXE_VERSION}"
    binary = download(f"{base}/{AXE_BINARY}")
    checksums = download(f"{base}/checksums.txt").decode()
    expected = next(
        (line.split()[0] for line in checksums.splitlines() if line.endswith(f" {AXE_BINARY}")),
        None,
    )
    if expected is None:
        sys.exit(f"{AXE_BINARY} is not in checksums.txt of axe {AXE_VERSION}")
    if hashlib.sha256(binary).hexdigest() != expected:
        sys.exit(f"{AXE_BINARY} does not match its checksum")
    path = bin_dir / "axe"
    path.write_bytes(binary)
    path.chmod(0o755)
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

    axe = install_axe(Path(tempfile.mkdtemp()))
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
        )
    finally:
        subprocess.run([str(axe), "preview", "simulator", "remove", udid], check=True)


if __name__ == "__main__":
    main()
