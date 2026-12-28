import { type AppContext } from "@/app/context";
import { upsertIdentity, upsertLinkedIdentity } from "@/chat/identities/sql";
import { parseSlackTeamId } from "@/chat/slack-format/ids";
import { createUserLookupTool } from "@/chat/tools/user-lookup";

export async function executeTool<TInput>(tool: any, input: TInput) {
  if (typeof tool?.execute !== "function") {
    throw new Error("tool execute function missing");
  }
  const prepared = tool.prepareArguments?.(input) ?? input;
  return await tool.execute(prepared, {} as any);
}

export function lookupTool(app: AppContext) {
  const teamId = parseSlackTeamId("T0TEST");
  if (!teamId) throw new Error("invalid test team id");
  return createUserLookupTool(app, teamId, ["slack", "github"], {
    fetch: async () => {
      throw new Error("userLookup tests make no provider requests");
    },
  });
}

export async function seedLinkedIdentities(
  app: AppContext,
  input: {
    githubId: string;
    githubHandle: string;
    slackUserId: string;
    slackHandle: string;
  },
) {
  const slackIdentity = await upsertIdentity(app, app.sql, {
    kind: "user",
    provider: "slack",
    providerTenantId: "T0TEST",
    providerSubjectId: input.slackUserId,
    email: `${input.slackHandle}@sentry.io`,
    emailVerified: true,
    displayName: input.slackHandle,
    handle: input.slackHandle,
  });
  if (!slackIdentity.userId) throw new Error("missing linked user");
  await upsertLinkedIdentity(app, app.sql, slackIdentity.userId, {
    kind: "user",
    provider: "github",
    providerSubjectId: input.githubId,
    handle: input.githubHandle,
  });
  return slackIdentity;
}
