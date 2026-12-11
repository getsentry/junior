import type { StoredSlackActor } from "@/chat/actor";
import type { ThreadReportStatus } from "./schema/status";
import { threadKindFromRow } from "@/threads/sql/thread-row";
import type { juniorThreads } from "@/db/schema";
import type { ThreadAccess } from "./access";
import { threadSummaryFromStoredThread } from "./summary";
import type { ThreadSummaryReport, ThreadSurface } from "./schema/thread";

export type ReportingThreadRow = {
  archivedAt: Date | null;
  channelName: string | null;
  conversationId: string;
  createdAt: Date;
  destinationId: string | null;
  durationMs: number;
  email: string | null;
  executionStatus: (typeof juniorThreads.$inferSelect)["executionStatus"];
  executionUpdatedAt: Date | null;
  fullName: string | null;
  handle: string | null;
  kind: (typeof juniorThreads.$inferSelect)["kind"];
  lastActivityAt: Date;
  parentConversationId: string | null;
  providerSubjectId: string | null;
  source: (typeof juniorThreads.$inferSelect)["source"];
  status: ThreadReportStatus;
  title: string | null;
  updatedAt: Date;
  usage: (typeof juniorThreads.$inferSelect)["usage"];
};

/** Return the dashboard label for a conversation surface. */
export function surfaceLabel(surface: ThreadSurface): string {
  if (surface === "scheduler") return "Scheduler";
  if (surface === "api") return "API";
  if (surface === "internal") return "Internal";
  return "Conversation";
}

/** Return the dashboard-safe Slack location label for a conversation. */
export function slackLocationLabel(args: {
  channel?: string | undefined;
  channelName?: string | undefined;
  channelNameRedacted?: boolean;
}): string | undefined {
  const channelId = args.channel;
  if (!channelId) return undefined;
  if (args.channelNameRedacted && args.channelName) return args.channelName;
  const name = args.channelName?.replace(/^#/, "");
  if (channelId.startsWith("D")) return "Direct Message";
  if (channelId.startsWith("C")) {
    return name ? `#${name}` : "Public Channel";
  }
  if (channelId.startsWith("G")) {
    if (name?.startsWith("mpdm-")) return "Group DM";
    return "Private Channel";
  }
  return name || channelId;
}

function actorFromRow(row: ReportingThreadRow): StoredSlackActor | undefined {
  const actor = {
    ...(row.email ? { email: row.email } : undefined),
    ...(row.fullName ? { fullName: row.fullName } : undefined),
    ...(row.providerSubjectId
      ? { slackUserId: row.providerSubjectId }
      : undefined),
    ...(row.handle ? { slackUserName: row.handle } : undefined),
  };
  return Object.keys(actor).length ? actor : undefined;
}

/** Project one SQL conversation row into a privacy-safe API summary. */
export function summaryFromRow(
  row: ReportingThreadRow,
  options: {
    access?: ThreadAccess | undefined;
    automationTitle?: string | undefined;
    firstHumanMessageText?: string | undefined;
    metrics?:
      | {
          durationMs: number;
          usage?: NonNullable<ReportingThreadRow["usage"]>;
        }
      | undefined;
  } = {},
): ThreadSummaryReport {
  const actor = actorFromRow(row);
  const conversation = {
    conversationId: row.conversationId,
    createdAtMs: row.createdAt.getTime(),
    kind: threadKindFromRow(row),
    lastActivityAtMs: row.lastActivityAt.getTime(),
    updatedAtMs: row.updatedAt.getTime(),
    execution: {
      status: row.executionStatus,
      ...(row.executionUpdatedAt
        ? { updatedAtMs: row.executionUpdatedAt.getTime() }
        : undefined),
    },
    ...(actor ? { actor } : undefined),
    ...(row.channelName ? { channelName: row.channelName } : undefined),
    ...(row.parentConversationId
      ? { parentConversationId: row.parentConversationId }
      : undefined),
    ...(row.archivedAt
      ? { archivedAtMs: row.archivedAt.getTime() }
      : undefined),
    ...(row.source ? { source: row.source } : undefined),
    ...(row.title ? { title: row.title } : undefined),
  };
  return threadSummaryFromStoredThread({
    access: options.access,
    automationTitle: options.automationTitle,
    conversation,
    durationMs: options.metrics?.durationMs ?? row.durationMs,
    firstHumanMessageText: options.firstHumanMessageText,
    status: row.status,
    ...(options.access?.visibility === "public" && row.destinationId
      ? { locationId: row.destinationId }
      : undefined),
    usage: options.metrics?.usage ?? row.usage ?? undefined,
  });
}
