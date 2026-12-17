import { and, eq, inArray, or, sql } from "drizzle-orm";
import * as z from "zod";
import type { AppContext } from "@/app/context-types";
import { logWarn } from "@/chat/logging";
import { runWithSlackInstallation } from "@/chat/slack/adapter-context";
import type { Message } from "chat";
import { getSlackThreadTs } from "@/chat/runtime/slack-message";
import { resolveSlackChannelIdFromMessage } from "@/chat/slack/context";
import { getSlackClient } from "@/chat/slack/client";
import { parseSlackMessageTs } from "@/chat/slack/timestamp";
import type { JuniorSqlDatabase } from "@/db/db";
import {
  juniorLeadRequests as requests,
  juniorThreadEvents as events,
  juniorThreads,
} from "@/db/schema";
import { awaitingDecision, storedReaction } from "@/lead/requests";
import { isLead } from "@/threads/kind-behavior";
import { settleProcessingReaction } from "./processing-reaction";

const slackMessage = z.object({ meta: z.object({ slackTs: z.string() }) });
const STATUS_REFRESH_MS = 45 * 60 * 1000;
const STATUS_REFRESH_LIMIT = 100;

export async function leadSession(
  app: Pick<AppContext, "stores">,
  conversationId: string,
  message: Message,
) {
  const threadTs = getSlackThreadTs(message);
  const channelId = resolveSlackChannelIdFromMessage(message);
  if (!threadTs || !channelId) return;
  const thread = await app.stores.conversations.get({ conversationId });
  return isLead(thread?.kind) ? { channelId, threadTs } : undefined;
}

export async function setLeadStatus(
  app: Pick<AppContext, "config">,
  place: { channelId: string; threadTs: string },
  status: "processing" | "suspended" | "active",
) {
  try {
    await getSlackClient(app, { timeoutMs: 1000 }).apiCall(
      "agents.sessions.setStatus",
      {
        channel_id: place.channelId,
        thread_ts: place.threadTs,
        status,
      },
    );
  } catch (error) {
    logWarn("slack.lead.status.failed", {
      "error.type": error instanceof Error ? error.name : "unknown",
    });
  }
}

export async function syncLeadSignals(
  app: Pick<AppContext, "config" | "slackAdapter" | "state"> & {
    sql: JuniorSqlDatabase;
  },
  turn: { conversationId: string } & (
    | { turnId: string }
    | { stopped: number[] }
  ),
): Promise<boolean> {
  const db = app.sql.db();
  const [thread] = await db
    .select({
      kind: juniorThreads.kind,
      location: juniorThreads.location,
      status: juniorThreads.status,
    })
    .from(juniorThreads)
    .where(eq(juniorThreads.threadId, turn.conversationId));
  if (!isLead(thread?.kind)) return false;
  const location = thread?.location;
  if (location?.provider !== "slack" || !location.threadTs) return true;
  const rows = await db
    .select({
      status: requests.status,
      reaction: sql<string | null>`(${storedReaction(db, events)})`,
      waiting: awaitingDecision(db),
      payload: events.payload,
    })
    .from(requests)
    .innerJoin(
      events,
      and(
        eq(events.threadId, requests.leadId),
        eq(events.seq, requests.messageSeq),
      ),
    )
    .where(
      and(
        eq(requests.leadId, turn.conversationId),
        or(
          eq(requests.status, "open"),
          "turnId" in turn
            ? eq(requests.closedByTurn, turn.turnId)
            : inArray(requests.messageSeq, turn.stopped),
        ),
      ),
    );
  if (!rows.length && "turnId" in turn) return true;
  const threadTs = location.threadTs;
  try {
    await runWithSlackInstallation(app, {
      adapter: app.slackAdapter(),
      installation: { teamId: location.teamId },
      task: async () => {
        for (const row of rows) {
          if (row.status === "open") continue;
          const message = slackMessage.safeParse(row.payload);
          const timestamp = message.success
            ? parseSlackMessageTs(message.data.meta.slackTs)
            : undefined;
          if (!timestamp) continue;
          // oxlint-disable-next-line no-await-in-loop -- Slack rate limits reactions in a channel.
          await settleProcessingReaction(app, {
            channelId: location.channelId,
            timestamp,
            outcome: row.status === "stopped" ? "stopped" : "completed",
            completedEmoji:
              row.status === "failed" ? "x" : (row.reaction ?? undefined),
          });
        }
        const active = rows.some((row) => row.status === "open");
        await setLeadStatus(
          app,
          { channelId: location.channelId, threadTs },
          active
            ? thread?.status === "needs_input" ||
              rows.some((row) => row.status === "open" && row.waiting)
              ? "suspended"
              : "processing"
            : "active",
        );
      },
    });
  } catch (error) {
    logWarn("slack.lead.receipt.failed", {
      "error.type": error instanceof Error ? error.name : "unknown",
    });
  }
  return true;
}

export async function refreshLeadStatuses(
  app: Pick<AppContext, "config" | "slackAdapter" | "state"> & {
    sql: JuniorSqlDatabase;
  },
): Promise<void> {
  const leads = await app.sql
    .db()
    .selectDistinct({ id: requests.leadId })
    .from(requests)
    .innerJoin(juniorThreads, eq(juniorThreads.threadId, requests.leadId))
    .where(
      and(
        eq(requests.status, "open"),
        eq(juniorThreads.kind, "lead"),
        sql`${juniorThreads.location}->>'provider' = 'slack'`,
      ),
    )
    .limit(STATUS_REFRESH_LIMIT);
  /* oxlint-disable no-await-in-loop -- Slack rate limits status calls. */
  for (const { id } of leads) {
    const key = `lead:status:${id}`;
    if (!(await app.state.setIfNotExists(key, true, STATUS_REFRESH_MS)))
      continue;
    await syncLeadSignals(app, { conversationId: id, stopped: [] });
  }
  /* oxlint-enable no-await-in-loop */
}
