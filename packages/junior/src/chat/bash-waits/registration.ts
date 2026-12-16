import type { PluginRegistration } from "@sentry/junior-plugin-api";
import { bashWaitReason } from "./wait-command";

export const BASH_WAITS_REGISTRATION_NAME = "bash-waits";

const NUDGE =
  "This command waits in bash. To wait for something outside the sandbox, such as a CI run, a deploy, or a reply, do not sleep or poll in bash: it holds the Turn open and repeats requests. End the Turn instead, after you call `watchEvents` for an event that starts a later Turn, or `watchTimer` when no event fits.";

export function bashWaitsRegistration(): PluginRegistration {
  return {
    manifest: {
      name: BASH_WAITS_REGISTRATION_NAME,
      displayName: "Bash waits",
      description: "Points a bash command that waits to watches",
    },
    hooks: {
      afterToolExecute(ctx) {
        if (ctx.tool.name !== "bash") return;
        const command = ctx.tool.input["command"];
        if (typeof command !== "string") return;
        const reason = bashWaitReason(command);
        if (reason) ctx.decision.nudge(NUDGE, { reason });
      },
    },
  };
}
