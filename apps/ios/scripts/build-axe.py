#!/usr/bin/env python3
"""Spike: build the axe CLI and its Swift helper tools from a source checkout.

axe does not commit the Go code for idb's gRPC API. Its `mise run proto` task
generates it from facebook/idb's idb.proto, so this does the same with the
protoc plugin versions that axe pins in .mise.toml, then builds axe. A build
without a version stamp is a dev build: it uses helper tools next to its own
binary, so this builds them there with the checkout's Package.resolved.
Otherwise axe builds them on first use, in the middle of `axe preview report`.

Usage: build-axe.py <axe-checkout> <idb.proto> <output-binary>
"""

import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

MODULE = "github.com/k-kohey/axe"
IDB_PACKAGE = f"{MODULE}/internal/idb/idbproto"
SWIFT_HELPERS = ["axe-parser", "axe-index-reader"]
PLUGINS = [
    "google.golang.org/protobuf/cmd/protoc-gen-go@v1.36.11",
    "google.golang.org/grpc/cmd/protoc-gen-go-grpc@v1.6.1",
]


def main() -> None:
    if len(sys.argv) != 4:
        sys.exit("usage: build-axe.py <axe-checkout> <idb.proto> <output-binary>")
    cmd_dir = Path(sys.argv[1]).resolve() / "cmd"
    idb_proto = Path(sys.argv[2]).resolve()
    output = Path(sys.argv[3]).resolve()

    gobin = tempfile.mkdtemp()
    env = {**os.environ, "GOBIN": gobin, "PATH": f"{gobin}{os.pathsep}{os.environ['PATH']}"}
    for plugin in PLUGINS:
        subprocess.run(["go", "install", plugin], check=True, env=env)

    # The M options set idb.proto's Go package, which axe's task patches into
    # the file instead.
    subprocess.run(
        [
            "protoc",
            f"--go_out={cmd_dir}", f"--go_opt=module={MODULE}", f"--go_opt=M{idb_proto.name}={IDB_PACKAGE}",
            f"--go-grpc_out={cmd_dir}", f"--go-grpc_opt=module={MODULE}",
            f"--go-grpc_opt=M{idb_proto.name}={IDB_PACKAGE}",
            f"--proto_path={idb_proto.parent}",
            str(idb_proto),
        ],
        check=True,
        env=env,
    )

    output.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(["go", "build", "-C", str(cmd_dir), "-trimpath", "-o", str(output), "./axe"], check=True, env=env)

    package = cmd_dir / "internal/preview/analysis/swift-analysis"
    for helper in SWIFT_HELPERS:
        subprocess.run(["swift", "build", "-c", "release", "--product", helper, "--package-path", str(package)], check=True)
        shutil.copy2(package / ".build/release" / helper, output.parent / helper)


if __name__ == "__main__":
    main()
