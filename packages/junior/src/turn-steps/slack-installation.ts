// A core Turn's Slack calls run under its workspace's installation token, as
// main binds it for its whole Slack Turn. Without it, a call with no binding
// of its own, such as a tool's, falls back to the env token.
import type { Source } from "@sentry/junior-plugin-api";
import type { AppContext } from "@/app/context-types";
import { runWithSlackInstallation } from "@/chat/slack/adapter-context";

/**
 * Runs `task` under the installation of the Slack workspace of `source`, the
 * Turn requester's Source. Any other Source runs it unbound.
 */
export async function inSourceSlackWorkspace<T>(
  app: Pick<AppContext, "slackAdapter" | "state">,
  source: Source | undefined,
  task: () => Promise<T>,
): Promise<T> {
  if (source?.kind !== "slack") {
    return await task();
  }
  return await runWithSlackInstallation(app, {
    adapter: app.slackAdapter(),
    installation: { teamId: source.teamId },
    task,
  });
}
