import { type AppContext } from "@/app/context";
import type { User } from "@sentry/junior-plugin-api";
import { upsertIdentity, upsertLinkedIdentity } from "@/chat/identities/sql";
import { resolveViewerUserFromSql } from "@/chat/identities/viewer";
import { juniorIdentities } from "@/db/schema";

export async function linkSlackUser(
  app: AppContext,
  email: string,
  slackUserId: string,
): Promise<User> {
  const user = await resolveViewerUserFromSql(app, app.sql.db(), email);
  if (!user) throw new Error(`no user for ${email}`);
  const now = new Date(1);
  await app.sql
    .db()
    .insert(juniorIdentities)
    .values({
      createdAt: now,
      displayName: email.split("@")[0]!,
      email,
      emailNormalized: email,
      emailVerified: true,
      id: `identity:${slackUserId}`,
      kind: "user",
      provider: "slack",
      providerSubjectId: slackUserId,
      providerTenantId: "T123",
      updatedAt: now,
      userId: user.id,
    })
    .onConflictDoUpdate({
      target: [
        juniorIdentities.provider,
        juniorIdentities.providerTenantId,
        juniorIdentities.providerSubjectId,
      ],
      set: { userId: user.id },
    });
  return user;
}

export async function seedLinkedPerson(
  app: AppContext,
  args: {
    email: string;
    linked?: { handle?: string; provider: string; subjectId: string };
    slackTeamId?: string;
    slackUserId: string;
  },
): Promise<string> {
  const slack = await upsertIdentity(app, app.sql, {
    kind: "user",
    provider: "slack",
    providerTenantId: args.slackTeamId ?? "T123",
    providerSubjectId: args.slackUserId,
    email: args.email,
    emailVerified: true,
  });
  if (args.linked) {
    await upsertLinkedIdentity(app, app.sql, slack.userId!, {
      kind: "user",
      provider: args.linked.provider,
      providerSubjectId: args.linked.subjectId,
      ...(args.linked.handle ? { handle: args.linked.handle } : undefined),
    });
  }
  return slack.userId!;
}
