import type { PluginCodeChanges } from "@sentry/junior-plugin-api";
import type { GitHubDb } from "../db/database.js";
import { listGitHubPullRequestRequesters } from "./store.js";

export async function syncGitHubPullRequestRequesters(args: {
  codeChanges: Pick<PluginCodeChanges, "associateRequesters" | "list">;
  db: GitHubDb;
  numbers: number[];
  repositoryFullName: string;
}): Promise<void> {
  const requesters = await listGitHubPullRequestRequesters(args.db, args);
  if (requesters.size === 0) return;
  const changes = await args.codeChanges.list({
    repository: {
      name: args.repositoryFullName,
      numbers: [...requesters.keys()],
    },
  });
  for (const change of changes) {
    const identityIds = requesters.get(change.number);
    if (!identityIds) continue;
    // oxlint-disable-next-line no-await-in-loop -- One small write per pull request, in order.
    await args.codeChanges.associateRequesters({
      identityIds,
      providerId: change.providerId,
    });
  }
}
