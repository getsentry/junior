import type { PluginRegistration } from "@sentry/junior-plugin-api";
import { bashWaitReason } from "./wait-command";

export const BASH_WAITS_REGISTRATION_NAME = "bash-waits";

const REDIRECT =
  "This command waits in bash, so it did not run: a sleep over 30 seconds or a loop that polls a remote host blocks the Turn. To wait for CI or another event, rely on the Watch that a tool result already set or call watchEvents, then end the Turn. For a delay, call watchTimer and end the Turn. For a command that you started, run it in the foreground with a longer `timeout_ms`. For a server, wait in the same call with a loop of short sleeps. Only when no Watch or timer fits, call bash again with `allow_wait` set to true.";

export function bashWaitsRegistration(): PluginRegistration {
  return {
    manifest: {
      name: BASH_WAITS_REGISTRATION_NAME,
      displayName: "Bash waits",
      description: "Refuses a bash command that waits and points to watches",
    },
    hooks: {
      beforeToolExecute(ctx) {
        if (ctx.tool.name !== "bash") return;
        const command = ctx.tool.input["command"];
        if (
          typeof command !== "string" ||
          ctx.tool.input["allow_wait"] === true
        ) {
          return;
        }
        const reason = bashWaitReason(command);
        if (reason) ctx.decision.redirect(REDIRECT, { reason });
      },
    },
  };
}
