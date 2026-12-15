import type {
  PluginStartedTaskDefinition,
  PluginState,
  PluginTaskStarter,
} from "@sentry/junior-plugin-api";
import * as z from "zod";
import type { GitHubInstallationEnv } from "./webhooks/installation-requests.js";
import {
  startedTaskSyncContext,
  syncGitHubPullRequestActions,
} from "./webhooks/pull-request-action.js";

export const GITHUB_PULL_REQUEST_ACTION_BACKFILL_TASK =
  "backfillPullRequestActions";

const VERSION = "v2";
const ASK_AFTER_REQUESTER_ACTED = false;
const CURSOR_KEY = `pull-request-action-backfill:${VERSION}:cursor`;
const DONE_KEY = `pull-request-action-backfill:${VERSION}:done`;
const RERUNS_KEY = `pull-request-action-backfill:${VERSION}:reruns`;

const PAGE_SIZE = 50;

const payloadSchema = z.object({}).strict();

export async function startGitHubPullRequestActionBackfill(args: {
  state: PluginState;
  tasks: PluginTaskStarter;
}): Promise<void> {
  if (await args.state.get(DONE_KEY)) return;
  const after = await args.state.get<number>(CURSOR_KEY);
  const reruns = await args.state.get<number>(RERUNS_KEY);
  await args.tasks.start({
    key: `pull-request-action-backfill:${VERSION}:${after ?? 0}:${reruns ?? 0}`,
    name: GITHUB_PULL_REQUEST_ACTION_BACKFILL_TASK,
    payload: {},
  });
}

export function githubPullRequestActionBackfillTask(args: {
  botEmail: () => string | undefined;
  env: Omit<GitHubInstallationEnv, "responses" | "tokens">;
}): PluginStartedTaskDefinition<typeof payloadSchema> {
  return {
    payload: payloadSchema,
    async run(ctx) {
      if (await ctx.state.get(DONE_KEY)) return;
      const after = (await ctx.state.get<number>(CURSOR_KEY)) ?? 0;
      const page = (await ctx.codeChanges.list({ state: "open" }))
        .map((change) => ({ change, id: Number(change.providerId) }))
        .filter(({ id }) => id > after)
        .sort((a, b) => a.id - b.id)
        .slice(0, PAGE_SIZE);
      const busy = await syncGitHubPullRequestActions({
        askAfterRequesterActed: ASK_AFTER_REQUESTER_ACTED,
        ...startedTaskSyncContext(ctx, {
          botEmail: args.botEmail(),
          env: args.env,
        }),
        deliveryId: `pull-request-action-backfill:${VERSION}`,
        targets: page.map(({ change }) => ({
          number: change.number,
          repositoryFullName: change.repository.name,
        })),
      });
      const last = page.at(-1);
      if (busy.length > 0) {
        await ctx.state.set(
          RERUNS_KEY,
          ((await ctx.state.get<number>(RERUNS_KEY)) ?? 0) + 1,
        );
      } else if (!last || page.length < PAGE_SIZE) {
        await ctx.state.set(DONE_KEY, true);
      } else {
        await ctx.state.set(CURSOR_KEY, last.id);
      }
    },
  };
}
