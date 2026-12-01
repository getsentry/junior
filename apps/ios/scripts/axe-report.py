#!/usr/bin/env python3
"""Spike: capture the shell `#Preview`s with `axe preview report`.

Installs a pinned axe release, boots a throwaway simulator with `sim.sh boot`
(JUNIOR_IOS_DEVICE picks the model), writes an HTML report with PNGs to the
output directory, and deletes the simulator.

Usage: axe-report.py <output-dir>
"""

import hashlib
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


def main() -> None:
    if len(sys.argv) != 2:
        sys.exit("usage: axe-report.py <output-dir>")
    output = Path(sys.argv[1]).resolve()

    axe = install_axe(Path(tempfile.mkdtemp()))
    subprocess.run(["xcodegen", "generate", "--quiet"], cwd=IOS_DIR, check=True)
    boot = subprocess.run(
        [str(IOS_DIR / "scripts/sim.sh"), "boot"], check=True, stdout=subprocess.PIPE, text=True
    )
    udid = boot.stdout.strip()
    try:
        subprocess.run(
            [
                str(axe), "preview", "report",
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
        subprocess.run(["xcrun", "simctl", "shutdown", udid], check=False)
        subprocess.run(["xcrun", "simctl", "delete", udid], check=True)


if __name__ == "__main__":
    main()
