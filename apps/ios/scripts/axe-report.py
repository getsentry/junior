#!/usr/bin/env python3
"""Spike: capture the shell `#Preview`s with `axe preview report`.

Runs an axe binary built from source. Boots a throwaway simulator with
`sim.sh boot` (JUNIOR_IOS_DEVICE picks the model), writes an HTML report with
PNGs to the output directory, and deletes the simulator. axe's xcodebuild uses
the same compilation cache settings as xcbuild.sh.

Usage: axe-report.py <axe-binary> <output-dir>
"""

import os
import subprocess
import sys
import tempfile
from pathlib import Path

PREVIEWS = "Junior/Previews/ShellPreviews.swift"
# axe waits this long after launch before it captures, so `.task` loads finish.
WAIT = "15s"

IOS_DIR = Path(__file__).resolve().parent.parent
# The spike workflow caches this between runs.
COMPILATION_CAS = IOS_DIR / ".build.noindex/axe-compilation-cache"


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


def main() -> None:
    if len(sys.argv) != 3:
        sys.exit("usage: axe-report.py <axe-binary> <output-dir>")
    axe = Path(sys.argv[1]).resolve()
    output = Path(sys.argv[2]).resolve()

    subprocess.run(["xcodegen", "generate", "--quiet"], cwd=IOS_DIR, check=True)
    boot = subprocess.run(
        [str(IOS_DIR / "scripts/sim.sh"), "boot"], check=True, stdout=subprocess.PIPE, text=True
    )
    udid = boot.stdout.strip()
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
        subprocess.run(["xcrun", "simctl", "shutdown", udid], check=False)
        subprocess.run(["xcrun", "simctl", "delete", udid], check=True)


if __name__ == "__main__":
    main()
