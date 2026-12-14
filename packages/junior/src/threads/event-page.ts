import type { AppContext } from "@/app/context-types";
import { hydrateMessageAttachments } from "./message-attachments";
import { readAgentMessagePeers } from "./agent-message-peers";
import {
  and,
  asc,
  desc,
  eq,
  getTableColumns,
  gt,
  inArray,
  lt,
  max,
  sql,
  type SQL,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { ThreadEvent } from "@/threads/history";
import { eventFromRow } from "@/threads/sql/history";
import { startSpan } from "@/chat/sentry";
import type { JuniorSqlDatabase } from "@/db/db";
import { juniorThreadEvents, juniorThreads } from "@/db/schema";
import type { ThreadReportEvent } from "./schema/thread";
import {
  threadReportToolResultIds,
  threadReportSourceEventTypes,
  projectThreadReportEventPage,
} from "./events";

const threadEventColumns = getTableColumns(juniorThreadEvents);
const MIN_SCAN_SIZE = 64;

async function readThreadEventRows(
  executor: JuniorSqlDatabase,
  args: {
    afterSeq?: number | SQL | undefined;
    beforeSeq?: number | undefined;
    conversationId: string;
    direction: "backward" | "forward";
    limit: number;
    subagentMarkerIds?: string[];
    toolCallIds?: string[];
    types?: ThreadEvent["data"]["type"][];
  },
) {
  return executor
    .db()
    .select({
      ...threadEventColumns,
      payload: sql<Record<string, unknown>>`case
        when ${juniorThreadEvents.type} in ('compaction', 'handoff')
        then jsonb_set(
          ${juniorThreadEvents.payload},
          '{replacementHistory}',
          '[]'::jsonb
        )
        else ${juniorThreadEvents.payload}
      end`,
    })
    .from(juniorThreadEvents)
    .where(
      and(
        eq(juniorThreadEvents.conversationId, args.conversationId),
        args.beforeSeq === undefined
          ? undefined
          : lt(juniorThreadEvents.seq, args.beforeSeq),
        args.afterSeq === undefined
          ? undefined
          : gt(juniorThreadEvents.seq, args.afterSeq),
        inArray(
          juniorThreadEvents.type,
          args.types ?? [...threadReportSourceEventTypes],
        ),
        args.subagentMarkerIds === undefined
          ? undefined
          : inArray(
              sql<string>`${juniorThreadEvents.payload}->>'subagentInvocationId'`,
              args.subagentMarkerIds,
            ),
        args.toolCallIds === undefined
          ? undefined
          : inArray(
              sql<string>`${juniorThreadEvents.payload}->>'toolCallId'`,
              args.toolCallIds,
            ),
      ),
    )
    .orderBy(
      args.direction === "forward"
        ? asc(juniorThreadEvents.seq)
        : desc(juniorThreadEvents.seq),
    )
    .limit(args.limit);
}

function readLatestTurnsPageStart(
  executor: JuniorSqlDatabase,
  conversationId: string,
  turns: number,
) {
  const started = alias(juniorThreadEvents, "started");
  const ended = alias(juniorThreadEvents, "ended");
  const turnStart = executor
    .db()
    .select({ seq: started.seq })
    .from(started)
    .where(
      and(
        eq(started.conversationId, conversationId),
        eq(started.type, "turn_started"),
      ),
    )
    .orderBy(desc(started.seq))
    .offset(turns - 1)
    .limit(1);
  return executor
    .db()
    .select({ seq: max(ended.seq) })
    .from(ended)
    .where(
      and(
        eq(ended.conversationId, conversationId),
        inArray(ended.type, ["turn_completed", "turn_failed"]),
        lt(ended.seq, sql`(${turnStart})`),
      ),
    );
}

async function readThreadIds(
  executor: JuniorSqlDatabase,
  events: readonly ThreadEvent[],
): Promise<Set<string>> {
  const ids = [
    ...new Set(
      events.flatMap((event) =>
        event.data.type === "subagent_started"
          ? [event.data.childConversationId]
          : [],
      ),
    ),
  ];
  if (ids.length === 0) return new Set();
  const rows = await executor
    .db()
    .select({ conversationId: juniorThreads.conversationId })
    .from(juniorThreads)
    .where(
      and(
        inArray(juniorThreads.conversationId, ids),
        eq(juniorThreads.kind, "thread"),
      ),
    );
  return new Set(rows.map((row) => row.conversationId));
}

async function readFirstEvent(
  executor: JuniorSqlDatabase,
  conversationId: string,
): Promise<ThreadEvent | undefined> {
  const [row] = await executor
    .db()
    .select(threadEventColumns)
    .from(juniorThreadEvents)
    .where(eq(juniorThreadEvents.conversationId, conversationId))
    .orderBy(asc(juniorThreadEvents.seq))
    .limit(1);
  return row ? eventFromRow(row) : undefined;
}

function projectEventPage(
  args: Parameters<typeof projectThreadReportEventPage>[0],
): ThreadReportEvent[] {
  return startSpan(
    {
      attributes: { "app.conversation.event.count": args.events.length },
      name: "Project conversation events",
      op: "function",
    },
    () => projectThreadReportEventPage(args),
  );
}

async function projectThreadEvents(
  app: Pick<
    AppContext,
    "config" | "plugins" | "slackUsers" | "sql" | "state" | "stores"
  >,
  args: {
    canExposePayload: boolean;
    conversationId: string;
    events: ThreadEvent[];
    firstEvent?: ThreadEvent;
  },
): Promise<ThreadReportEvent[]> {
  const events = args.events.sort((left, right) => left.seq - right.seq);
  const firstSeq = events[0]?.seq;
  const endedMarkerIds = [
    ...new Set(
      events.flatMap((event) =>
        event.data.type === "subagent_ended"
          ? [event.data.subagentInvocationId]
          : [],
      ),
    ),
  ];
  const toolResultIds = threadReportToolResultIds(events);
  const [turnBoundaryRows, modelCallRows, subagentStartRows, toolStartRows] =
    await Promise.all([
      firstSeq === undefined
        ? []
        : readThreadEventRows(app.sql, {
            conversationId: args.conversationId,
            beforeSeq: firstSeq,
            direction: "backward",
            limit: 1,
            types: ["turn_started", "turn_completed", "turn_failed"],
          }),
      firstSeq === undefined
        ? []
        : readThreadEventRows(app.sql, {
            conversationId: args.conversationId,
            beforeSeq: firstSeq,
            direction: "backward",
            limit: 1,
            types: ["assistant_message"],
          }),
      endedMarkerIds.length === 0
        ? []
        : readThreadEventRows(app.sql, {
            conversationId: args.conversationId,
            direction: "forward",
            limit: endedMarkerIds.length,
            subagentMarkerIds: endedMarkerIds,
            types: ["subagent_started"],
          }),
      toolResultIds.length === 0
        ? []
        : readThreadEventRows(app.sql, {
            conversationId: args.conversationId,
            direction: "forward",
            limit: toolResultIds.length,
            toolCallIds: toolResultIds,
            types: ["tool_execution_started"],
          }),
      args.canExposePayload
        ? hydrateMessageAttachments(app.sql, args.conversationId, events)
        : undefined,
    ]);

  const subagentStartEvents = subagentStartRows.map(eventFromRow);
  const [threadIds, agentMessagePeers] = await Promise.all([
    readThreadIds(app.sql, [...events, ...subagentStartEvents]),
    args.canExposePayload
      ? readAgentMessagePeers(app, args.conversationId, events)
      : undefined,
  ]);
  const projected = projectEventPage({
    app,
    canExposePayload: args.canExposePayload,
    events,
    ...(args.firstEvent ? { firstEvent: args.firstEvent } : undefined),
    subagentStartEvents,
    threadIds,
    toolStartEvents: toolStartRows.map(eventFromRow),
    modelContextEvents: [...turnBoundaryRows, ...modelCallRows]
      .sort((left, right) => left.seq - right.seq)
      .map(eventFromRow),
  });
  if (!agentMessagePeers?.size) return projected;
  return projected.map((event) => {
    const peers = agentMessagePeers.get(event.seq);
    return peers ? { ...event, agentMessagePeers: peers } : event;
  });
}

async function scanThreadEventPage(
  app: Pick<
    AppContext,
    "config" | "plugins" | "slackUsers" | "sql" | "state" | "stores"
  >,
  args: {
    afterSeq?: number | SQL;
    beforeSeq?: number | undefined;
    canExposePayload: boolean;
    conversationId: string;
    direction: "backward" | "forward";
    limit: number;
  },
): Promise<ThreadReportEvent[]> {
  const scanSize = Math.max(args.limit + 1, MIN_SCAN_SIZE);
  const firstEventRead = readFirstEvent(app.sql, args.conversationId);
  const windowed = args.direction === "backward" && args.afterSeq === undefined;
  const events: ThreadEvent[] = [];
  let { afterSeq, beforeSeq } = args;
  if (windowed && beforeSeq === undefined) {
    beforeSeq =
      (await readThreadLastEventSeq(app.sql, args.conversationId)) + 1;
  }
  let windowSize = scanSize;
  let firstEvent: ThreadEvent | undefined;
  let counted = 0;

  while (counted <= args.limit) {
    const windowStart = windowed ? beforeSeq! - windowSize : undefined;
    // oxlint-disable-next-line no-await-in-loop -- Each scan starts after the last row of the scan before.
    const [batch, first] = await Promise.all([
      readThreadEventRows(app.sql, {
        afterSeq: windowStart === undefined ? afterSeq : windowStart - 1,
        beforeSeq,
        conversationId: args.conversationId,
        direction: args.direction,
        limit: scanSize,
      }),
      firstEventRead,
    ]);
    firstEvent = first;

    const decoded = startSpan(
      {
        attributes: { "app.conversation.event.count": batch.length },
        name: "Decode conversation events",
        op: "function",
      },
      () => batch.map(eventFromRow).sort((left, right) => left.seq - right.seq),
    );
    events.push(...decoded);
    counted += projectEventPage({
      app,
      canExposePayload: args.canExposePayload,
      events: decoded,
      ...(firstEvent ? { firstEvent } : undefined),
    }).length;
    if (batch.length === scanSize) {
      if (args.direction === "backward") beforeSeq = batch.at(-1)!.seq;
      else afterSeq = batch.at(-1)!.seq;
      continue;
    }
    if (windowStart === undefined || windowStart <= (firstEvent?.seq ?? 0)) {
      break;
    }
    beforeSeq = windowStart;
    windowSize *= 2;
  }

  return projectThreadEvents(app, {
    canExposePayload: args.canExposePayload,
    conversationId: args.conversationId,
    events,
    ...(firstEvent ? { firstEvent } : undefined),
  });
}

export async function readThreadEventPage(
  app: Pick<
    AppContext,
    "config" | "plugins" | "slackUsers" | "sql" | "state" | "stores"
  >,
  args: {
    beforeSeq?: number | undefined;
    canExposePayload: boolean;
    conversationId: string;
    latestTurns?: number | undefined;
    limit: number;
  },
): Promise<{
  events: ThreadReportEvent[];
  previousSeq?: number;
}> {
  const { latestTurns, ...pageArgs } = args;
  const pageStart =
    latestTurns === undefined
      ? undefined
      : readLatestTurnsPageStart(app.sql, args.conversationId, latestTurns);
  const [projected, startRows] = await Promise.all([
    scanThreadEventPage(app, {
      ...pageArgs,
      ...(pageStart
        ? { afterSeq: sql`coalesce((${pageStart}), -1)` }
        : undefined),
      direction: "backward",
    }),
    pageStart,
  ]);
  const events = projected.slice(-args.limit);
  const hasEarlier =
    projected.length > events.length || (startRows?.[0]?.seq ?? null) !== null;
  return {
    events,
    ...(hasEarlier && events[0] ? { previousSeq: events[0].seq } : undefined),
  };
}

export async function readThreadEventPageAround(
  app: Pick<
    AppContext,
    "config" | "plugins" | "slackUsers" | "sql" | "state" | "stores"
  >,
  args: {
    canExposePayload: boolean;
    conversationId: string;
    limit: number;
    seq: number;
  },
): Promise<{
  events: ThreadReportEvent[];
  nextSeq?: number;
  previousSeq?: number;
}> {
  const { seq, ...pageArgs } = args;
  const beforeLimit = Math.floor(args.limit / 2);
  const [before, after] = await Promise.all([
    beforeLimit > 0
      ? readThreadEventPage(app, {
          ...pageArgs,
          beforeSeq: seq + 1,
          limit: beforeLimit,
        })
      : undefined,
    readThreadEventPageAfter(app, {
      ...pageArgs,
      afterSeq: seq,
      limit: args.limit - beforeLimit,
    }),
  ]);
  return {
    events: [...(before?.events ?? []), ...after.events],
    ...(after.nextSeq === undefined ? undefined : { nextSeq: after.nextSeq }),
    ...(before?.previousSeq === undefined
      ? undefined
      : { previousSeq: before.previousSeq }),
  };
}

export async function readThreadEventPageAfter(
  app: Pick<
    AppContext,
    "config" | "plugins" | "slackUsers" | "sql" | "state" | "stores"
  >,
  args: {
    afterSeq: number;
    canExposePayload: boolean;
    conversationId: string;
    limit: number;
  },
): Promise<{
  events: ThreadReportEvent[];
  nextSeq?: number;
}> {
  const projected = await scanThreadEventPage(app, {
    ...args,
    direction: "forward",
  });
  const events = projected.slice(0, args.limit);
  return {
    events,
    ...(projected.length > events.length
      ? { nextSeq: events.at(-1)!.seq }
      : undefined),
  };
}

export async function readThreadLastEventSeq(
  executor: JuniorSqlDatabase,
  conversationId: string,
): Promise<number> {
  const [row] = await executor
    .db()
    .select({ seq: max(juniorThreadEvents.seq) })
    .from(juniorThreadEvents)
    .where(eq(juniorThreadEvents.conversationId, conversationId));
  return row?.seq ?? -1;
}

export async function readThreadMessageEventSeq(
  executor: JuniorSqlDatabase,
  conversationId: string,
  messageId: string,
): Promise<number | undefined> {
  const [row] = await executor
    .db()
    .select({ seq: juniorThreadEvents.seq })
    .from(juniorThreadEvents)
    .where(
      and(
        eq(juniorThreadEvents.conversationId, conversationId),
        eq(juniorThreadEvents.type, "message"),
        sql`${juniorThreadEvents.payload}->>'messageId' = ${messageId}`,
      ),
    )
    .orderBy(asc(juniorThreadEvents.seq))
    .limit(1);
  return row?.seq;
}
