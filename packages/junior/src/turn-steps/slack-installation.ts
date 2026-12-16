import type { Source } from "@sentry/junior-plugin-api";
import type { AppContext } from "@/app/context-types";
import { runWithSlackInstallation } from "@/chat/slack/adapter-context";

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
