import type { ToolRegistrationHookContext } from "@sentry/junior-plugin-api";
import { gitHubDbSchema } from "../db/database.js";
import { linkedGitHubLogin } from "../tool-support/attribution.js";
import { listGitHubPullRequestOpeners } from "./store.js";

export async function readPullRequestRequesterLogin(
  ctx: {
    db: unknown;
    users: Pick<ToolRegistrationHookContext["users"], "readIdentity">;
  },
  target: { number: number; repositoryFullName: string },
): Promise<string | undefined> {
  const openers = await listGitHubPullRequestOpeners(
    gitHubDbSchema.parse(ctx.db),
    {
      numbers: [target.number],
      repositoryFullName: target.repositoryFullName,
    },
  );
  const opener = openers.get(target.number);
  return opener?.threadId
    ? linkedGitHubLogin((await ctx.users.readIdentity(opener.identityId))?.user)
    : undefined;
}
