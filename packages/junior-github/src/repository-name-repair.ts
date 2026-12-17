import pLimit from "p-limit";
import type {
  PluginStartedTaskDefinition,
  PluginState,
  PluginTaskStarter,
} from "@sentry/junior-plugin-api";
import * as z from "zod";
import { githubRepositoryMove, orderRepositoryRenames } from "./annotations.js";

export const GITHUB_REPOSITORY_NAME_REPAIR_TASK = "repairRepositoryNames";

const DONE_KEY = "repository-name-repair:done";

const READ_CONCURRENCY = 4;

const payloadSchema = z.object({}).strict();

export async function startGitHubRepositoryNameRepair(args: {
  state: PluginState;
  tasks: PluginTaskStarter;
}): Promise<void> {
  if (await args.state.get(DONE_KEY)) return;
  await args.tasks.start({
    key: "repository-name-repair",
    name: GITHUB_REPOSITORY_NAME_REPAIR_TASK,
    payload: {},
  });
}

export function githubRepositoryNameRepairTask(
  loadFullNames: () => Promise<
    (repositoryId: string) => Promise<string | undefined>
  >,
): PluginStartedTaskDefinition<typeof payloadSchema> {
  return {
    payload: payloadSchema,
    async run(ctx) {
      if (await ctx.state.get(DONE_KEY)) return;
      const stored = new Map<string, string>();
      for (const change of await ctx.codeChanges.list({})) {
        stored.set(change.repository.providerId, change.repository.name);
      }
      if (stored.size > 0) {
        const readFullName = await loadFullNames();
        const updatedAt = new Date();
        const renames: [from: string, to: string][] = [];
        await pLimit(READ_CONCURRENCY).map(
          [...stored],
          async ([providerId, name]) => {
            try {
              const fullName = await readFullName(providerId);
              if (!fullName || fullName === name) return;
              await ctx.codeChanges.recordRepository({
                name: fullName,
                providerId,
                updatedAt,
              });
              renames.push([name, fullName]);
            } catch (error) {
              ctx.log.error(
                "GitHub repository name repair failed",
                { repositoryId: providerId },
                error,
              );
            }
          },
        );
        const { cyclic, ordered } = orderRepositoryRenames(renames);
        for (const [from, to] of ordered) {
          try {
            // oxlint-disable-next-line no-await-in-loop -- Few repositories move, and each move is one write.
            await ctx.annotations.objectsMoved(githubRepositoryMove(from, to));
          } catch (error) {
            ctx.log.error(
              "GitHub repository Annotation move failed",
              { from, to },
              error,
            );
          }
        }
        for (const [from, to] of cyclic) {
          ctx.log.error("GitHub repository renames form a cycle", { from, to });
        }
      }
      await ctx.state.set(DONE_KEY, true);
    },
  };
}
