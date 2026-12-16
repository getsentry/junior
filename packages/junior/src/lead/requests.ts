import {
  and,
  asc,
  eq,
  exists,
  inArray,
  lte,
  not,
  notExists,
  sql,
} from "drizzle-orm";
import { requestLabel, type LeadOutcome } from "./decision";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import type { ToolRuntimeContext } from "@/chat/tool-support/types";
import type { JuniorDatabase } from "@/db/db";
import {
  juniorInboxItems as items,
  juniorThreads as children,
  juniorLeadRequests as requests,
  juniorLeadWork,
  juniorThreadEvents as events,
} from "@/db/schema";
import { inboxItemOwnedByThread } from "@/inbox/owner";
import { threadDetailTouch } from "@/threads/sql/detail-version";

type Context = Pick<ToolRuntimeContext, "app" | "conversationId" | "turnId">;

/** A question blocks only the Request that asked it, even across Turns. */
export function awaitingDecision(db: JuniorDatabase) {
  return exists(
    db
      .select({ id: items.id })
      .from(items)
      .where(
        and(
          inboxItemOwnedByThread(requests.leadId),
          eq(items.status, "open"),
          sql`${items.request}->>'leadRequestSeq' = ${requests.messageSeq}::text`,
        ),
      ),
  );
}

/** Resolve a call against only the open Requests of its own Lead. */
export async function openRequests(context: Context) {
  const db = context.app.sql.db();
  const rows = await db
    .select({
      seq: requests.messageSeq,
      turnId: requests.openedByTurn,
      waiting: awaitingDecision(db),
      working: exists(
        db
          .select({ id: juniorLeadWork.childId })
          .from(juniorLeadWork)
          .innerJoin(children, eq(children.threadId, juniorLeadWork.childId))
          .where(
            and(
              eq(juniorLeadWork.leadId, requests.leadId),
              eq(juniorLeadWork.messageSeq, requests.messageSeq),
              eq(children.status, "working"),
            ),
          ),
      ),
    })
    .from(requests)
    .where(
      and(
        eq(requests.leadId, context.conversationId),
        eq(requests.status, "open"),
      ),
    )
    .orderBy(asc(requests.messageSeq));
  const current = rows.filter((row) => row.turnId === context.turnId);
  const candidates = current.length ? current : rows;
  function requireOpen(id: string) {
    const row = rows.find((row) => requestLabel(row.seq) === id);
    if (!row)
      throw new ToolInputError("Choose an open Request from <requests>.");
    return row;
  }
  return {
    requireReady(id: string) {
      const row = requireOpen(id);
      if (row.waiting)
        throw new ToolInputError(
          "The person already has the question. End without reply until they answer.",
        );
      if (row.working)
        throw new ToolInputError(
          "A child is still working on this Request. End without reply until its result arrives.",
        );
    },
    select(id?: string) {
      if (id) return requireOpen(id).seq;
      if (candidates.length > 1)
        throw new ToolInputError(
          "Several Requests are open. Specify the Request id from <requests>.",
        );
      return candidates[0]?.seq;
    },
  };
}

/** Link a child to the Request it started or continued. */
export async function linkRequestWork(
  context: Context,
  seq: number,
  childId: string,
) {
  const db = context.app.sql.db();
  await db
    .with(threadDetailTouch(db, [context.conversationId]))
    .insert(juniorLeadWork)
    .values({ leadId: context.conversationId, messageSeq: seq, childId })
    .onConflictDoNothing();
}

/** Close only Requests covered by a delivered reply or an explicit reaction. */
export async function closeRequests(
  db: JuniorDatabase,
  leadId: string,
  turnId: string,
  outcomes: LeadOutcome,
) {
  const close = async (
    status: "done" | "failed",
    ids: string[],
    reaction?: string,
  ) => {
    if (ids.length === 0) return;
    await db
      .with(threadDetailTouch(db, [leadId]))
      .update(requests)
      .set({ status, closedByTurn: turnId, reaction: reaction ?? null })
      .where(
        and(
          eq(requests.leadId, leadId),
          eq(requests.status, "open"),
          reaction ? not(awaitingDecision(db)) : undefined,
          // A reaction alone can close a Request. Work wins a mixed call.
          reaction
            ? notExists(
                db
                  .select({ seq: juniorLeadWork.messageSeq })
                  .from(juniorLeadWork)
                  .where(
                    and(
                      eq(juniorLeadWork.leadId, requests.leadId),
                      eq(juniorLeadWork.messageSeq, requests.messageSeq),
                    ),
                  ),
              )
            : undefined,
          inArray(
            requests.messageSeq,
            ids.map((id) => Number(id.slice(1)) - 1),
          ),
        ),
      );
  };
  await close("done", outcomes.requests?.done ?? []);
  await close("failed", outcomes.requests?.failed ?? []);
  for (const reaction of outcomes.reactions) {
    // oxlint-disable-next-line no-await-in-loop -- The first reaction wins.
    await close("done", [reaction.request], reaction.emoji);
  }
}

/** A failed Turn can fail its own inputs, never another person's work. */
export async function failTurnRequests(
  db: JuniorDatabase,
  leadId: string,
  turnId: string,
) {
  await db
    .update(requests)
    .set({ status: "failed", closedByTurn: turnId })
    .where(
      and(
        eq(requests.leadId, leadId),
        eq(requests.openedByTurn, turnId),
        eq(requests.status, "open"),
      ),
    );
}

/** Cancel only the open Requests covered by a person's stop. */
export async function stopRequests(
  db: JuniorDatabase,
  leadIds: string[],
  cutoffMs?: number,
) {
  if (!leadIds.length) return [];
  const cancelled = await db
    .update(requests)
    .set({ status: "stopped" })
    .where(
      and(
        inArray(requests.leadId, leadIds),
        eq(requests.status, "open"),
        cutoffMs === undefined
          ? undefined
          : exists(
              db
                .select({ seq: events.seq })
                .from(events)
                .where(
                  and(
                    eq(events.threadId, requests.leadId),
                    eq(events.seq, requests.messageSeq),
                    lte(events.createdAt, new Date(cutoffMs)),
                  ),
                ),
            ),
      ),
    )
    .returning({ leadId: requests.leadId, seq: requests.messageSeq });
  return leadIds.map((conversationId) => ({
    conversationId,
    stopped: cancelled.flatMap((row) =>
      row.leadId === conversationId ? [row.seq] : [],
    ),
  }));
}
