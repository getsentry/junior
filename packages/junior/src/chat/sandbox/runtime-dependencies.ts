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

export const GLOBAL_RUNTIME_DEPENDENCIES: PluginRuntimeDependency[] = [
  { type: "system", package: "docker.io" },
  { type: "system", package: "docker-buildx" },
  { type: "system", package: "docker-compose-v2" },
  { type: "system", package: "ripgrep" },
  { type: "system", package: "unzip" },
  { type: "system", package: "make" },
  { type: "system", package: "direnv" },
];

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
        writeExecutableCommand(
          "/usr/local/bin/docker",
          DOCKER_CLI_WRAPPER_SCRIPT,
        ),
      ].join("\n"),
    ],
    sudo: true,
  },
];
