import type { User } from "@sentry/junior-plugin-api";
import { and, eq } from "drizzle-orm";
import type { AppContext } from "@/app/context-types";
import type { JuniorDatabase } from "@/db/db";
import { runWithSlackInstallation } from "@/chat/slack/adapter-context";
import {
  BUSY,
  continueThreadInSlack,
  type ContinueInSlackChannel,
} from "@/chat/slack/continue-in-slack";
import { canContinueInSlack } from "@/threads/kind-behavior";
import { parseSlackChannelId, parseSlackTeamId } from "@/chat/slack-format/ids";
import { juniorDestinations } from "@/db/schema";
import { throwApiError } from "@/operations/http";
import type {
  ContinueThreadInSlackBody,
  ContinueThreadInSlackResponse,
} from "@/chat/slack/schema/continue-in-slack";
import { readThreadAccessFromSql } from "@/threads/access";

async function readSlackChannelLocation(
  db: JuniorDatabase,
  locationId: string,
): Promise<ContinueInSlackChannel | undefined> {
  const [row] = await db
    .select({
      channelId: juniorDestinations.providerDestinationId,
      displayName: juniorDestinations.displayName,
      teamId: juniorDestinations.providerTenantId,
    })
    .from(juniorDestinations)
    .where(
      and(
        eq(juniorDestinations.id, locationId),
        eq(juniorDestinations.provider, "slack"),
        eq(juniorDestinations.kind, "channel"),
      ),
    );
  const channelId = parseSlackChannelId(row?.channelId);
  const teamId = parseSlackTeamId(row?.teamId);
  if (!row || !channelId || !teamId) return undefined;
  return {
    channelId,
    ...(row.displayName ? { channelName: row.displayName } : undefined),
    teamId,
  };
}

export async function continueThreadInSlackForViewer(
  app: Pick<AppContext, "config" | "slackAdapter" | "sql" | "state" | "stores">,
  viewer: User,
  threadId: string,
  body: ContinueThreadInSlackBody,
): Promise<ContinueThreadInSlackResponse> {
  const db = app.sql.db();
  const thread = await app.stores.threads.get({
    threadId,
  });
  const access = thread
    ? (await readThreadAccessFromSql(db, [threadId], viewer)).get(threadId)
    : undefined;
  if (!thread || !access?.canViewPrivateContent) {
    throwApiError(404, "Thread not found.");
  }
  if (!access.isParticipant) {
    throwApiError(403, "Only conversation participants can move it to Slack.");
  }
  if (!canContinueInSlack(thread, access)) {
    throwApiError(
      409,
      "Only a public dashboard conversation can move to Slack, once.",
    );
  }
  const channel = await readSlackChannelLocation(db, body.locationId);
  if (!channel) throwApiError(404, "Channel not found.");

  const result = await runWithSlackInstallation(app, {
    adapter: app.slackAdapter(),
    installation: { teamId: channel.teamId },
    task: () =>
      continueThreadInSlack(app, {
        actorName: viewer.displayName ?? viewer.email,
        channel,
        conversation: thread,
      }),
  });
  if (result.status === "busy") throwApiError(409, BUSY);
  if (result.status === "refused") throwApiError(409, result.message);
  return {
    threadId,
    ...(result.channelName ? { channelName: result.channelName } : undefined),
    ...(result.locationUrl ? { locationUrl: result.locationUrl } : undefined),
  };
}
