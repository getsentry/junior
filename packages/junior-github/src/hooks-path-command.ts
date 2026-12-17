import { parseShellCommands } from "@sentry/junior-plugin-api";
import { GIT_OPTIONS_WITH_VALUE } from "./clone-command.js";

const HOOKS_PATH_REDIRECT_MESSAGE =
  "Do not override core.hooksPath. The runtime's Git hooks set commit attribution. To skip the repository's pre-commit and commit-msg hooks, use `git commit --no-verify`.";

export function gitHooksPathOverrideRedirect(
  command: string,
): string | undefined {
  return parseShellCommands(command).some(overridesHooksPath)
    ? HOOKS_PATH_REDIRECT_MESSAGE
    : undefined;
}

function overridesHooksPath([program, ...args]: string[]): boolean {
  if (program !== "git") {
    return false;
  }
  for (let index = 0; args[index]?.startsWith("-"); index += 1) {
    const option = args[index]!;
    const value = option.startsWith("--config-env=")
      ? option.slice("--config-env=".length)
      : option === "-c" || option === "--config-env"
        ? args[index + 1]
        : undefined;
    if (value?.toLowerCase().startsWith("core.hookspath=")) {
      return true;
    }
    if (GIT_OPTIONS_WITH_VALUE.has(option)) {
      index += 1;
    }
  }
  return false;
}
