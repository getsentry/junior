import type {
  PluginRuntimeDependency,
  PluginRuntimePostinstallCommand,
} from "@/chat/plugins/types";
import {
  DOCKER_CLI_WRAPPER_SCRIPT,
  DOCKER_COMPOSE_CLI_WRAPPER_SCRIPT,
  DOCKER_DAEMON_JSON,
  DOCKER_ENSURE_SCRIPT,
} from "@/chat/sandbox/guest-docker";
import { SANDBOX_WORKSPACE_ROOT } from "@/chat/sandbox/paths";

// Ubuntu package names. Verify additions with `apt-get install` in a fresh
// sandbox on `SANDBOX_RUNTIME`. Entries install in this order.
export const GLOBAL_RUNTIME_DEPENDENCIES: PluginRuntimeDependency[] = [
  { type: "system", package: "docker.io" },
  { type: "system", package: "docker-buildx" },
  { type: "system", package: "docker-compose-v2" },
  { type: "system", package: "ripgrep" },
  // Workspace setup scripts run repo tooling that calls `make`, such as
  // getsentry's `devenv sync`. The base image does not include it.
  { type: "system", package: "make" },
];

/**
 * Download flags for snapshot builds. `--retry` repeats only failures that
 * curl treats as transient, such as timeouts and HTTP 408, 429, 500, 502,
 * 503, and 504. Other errors, such as a 404, still fail the build at once.
 */
export const CURL_DOWNLOAD_ARGS = [
  "--fail",
  "--location",
  "--silent",
  "--show-error",
  "--retry",
  "3",
];

function writeFileCommand(
  path: string,
  contents: string,
  mode = "0644",
): string {
  const payload = Buffer.from(contents, "utf8").toString("base64");
  return [
    `printf '%s' '${payload}' | base64 -d > ${path}`,
    `chmod ${mode} ${path}`,
  ].join("\n");
}

function writeExecutableCommand(path: string, contents: string): string {
  return writeFileCommand(path, contents, "0755");
}

// Install a dockerd helper and PATH wrappers so nested Docker works after
// snapshot boot.
export const GLOBAL_RUNTIME_POSTINSTALL: PluginRuntimePostinstallCommand[] = [
  {
    cmd: "sh",
    args: [
      "-c",
      [
        "set -eu",
        "mkdir -p /etc/docker /usr/local/bin",
        `mkdir -p ${SANDBOX_WORKSPACE_ROOT}/.junior/bin`,
        writeFileCommand("/etc/docker/daemon.json", DOCKER_DAEMON_JSON),
        writeExecutableCommand(
          "/usr/local/bin/junior-ensure-docker",
          DOCKER_ENSURE_SCRIPT,
        ),
        // PATH wrappers auto-start dockerd for both CLI entrypoints.
        writeExecutableCommand(
          "/usr/local/bin/docker-compose",
          DOCKER_COMPOSE_CLI_WRAPPER_SCRIPT,
        ),
        writeExecutableCommand(
          `${SANDBOX_WORKSPACE_ROOT}/.junior/bin/docker`,
          DOCKER_CLI_WRAPPER_SCRIPT,
        ),
        writeExecutableCommand(
          `${SANDBOX_WORKSPACE_ROOT}/.junior/bin/docker-compose`,
          DOCKER_COMPOSE_CLI_WRAPPER_SCRIPT,
        ),
        // Prefer the wrapper over /usr/bin/docker for non-login shells too.
        writeExecutableCommand(
          "/usr/local/bin/docker",
          DOCKER_CLI_WRAPPER_SCRIPT,
        ),
      ].join("\n"),
    ],
    sudo: true,
  },
];
