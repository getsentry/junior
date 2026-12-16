import type { LiveAnnotation } from "@sentry/junior-plugin-api";
import { currentProgress } from "./progress";
import { awaitingDecision, storedReaction } from "./requests";
import { and, asc, eq, exists, isNull } from "drizzle-orm";
import type { JuniorDatabase } from "@/db/db";
import {
  juniorLeadRequests as requests,
  juniorLeadWork as work,
  juniorThreads,
  juniorThreadAnnotations as annotations,
  juniorThreadEvents as messages,
} from "@/db/schema";
import {
  threadStatusColumn,
  type StoredThreadStatus,
} from "@/threads/sql/stored-status";
import type { ThreadDetailReport } from "@/threads/schema/thread";

/** Count only the changes of open Requests that this viewer can see. */
export function openChangeStatus(
  linked: readonly { plugin: string | null; key: string | null }[],
  visible: readonly LiveAnnotation[],
) {
  const keys = new Set(
    linked.map(({ plugin, key }) => JSON.stringify([plugin, key])),
  );
  let open = 0;
  let green = 0;
  let pulls = true;
  for (const annotation of visible) {
    if (
      annotation.kind !== "object" ||
      annotation.objectType !== "code_change" ||
      annotation.status !== "open" ||
      !keys.delete(JSON.stringify([annotation.plugin, annotation.key]))
    )
      continue;
    open++;
    pulls &&= annotation.displayType === "Pull request";
    if (annotation.facts?.type !== "code_change") continue;
    const checks = annotation.facts.checks;
    if (
      checks &&
      checks !== "pending" &&
      checks.passed > 0 &&
      checks.failed === 0 &&
      checks.pending === 0
    )
      green++;
  }
  if (!open) return undefined;
  const noun = pulls ? "PR" : "change";
  return (
    open +
    " " +
    noun +
    (open === 1 ? "" : "s") +
    " open" +
    (green ? " · " + green + " of " + open + " green" : "")
  );
}

function progress(
  children: Map<string, StoredThreadStatus>,
  status: StoredThreadStatus,
  changes: string | undefined,
  phrase?: string,
) {
  const states = [...children.values()];
  if (status === "needs_input" || states.includes("needs_input"))
    return "Needs your input";
  if (status === "stopped") return undefined;
  if (changes) return phrase ? changes + " · " + phrase : changes;
  if (states.length === 0) return phrase ?? "Working";
  const done = states.filter((state) => state === "done").length;
  const count = done + " of " + states.length + " complete";
  if (phrase) return count + " · " + phrase;
  if (states.includes("failed")) return count + " · Checking a failure";
  if (done === states.length) return count + " · Checking results";
  return count;
}

/** Read receipts and open child work beside the rest of the Thread detail. */
export async function readLeadState(db: JuniorDatabase, leadId: string) {
  const [receipts, linked, [thread]] = await Promise.all([
    db
      .select({
        seq: requests.messageSeq,
        status: requests.status,
        reacted: exists(storedReaction(db, messages)),
        waiting: awaitingDecision(db),
      })
      .from(requests)
      .innerJoin(
        messages,
        and(
          eq(messages.threadId, requests.leadId),
          eq(messages.seq, requests.messageSeq),
        ),
      )
      .where(eq(requests.leadId, leadId))
      .orderBy(asc(requests.messageSeq)),
    db
      .select({
        childId: work.childId,
        key: annotations.key,
        plugin: annotations.plugin,
        status: threadStatusColumn(juniorThreads),
      })
      .from(work)
      .innerJoin(
        requests,
        and(
          eq(requests.leadId, work.leadId),
          eq(requests.messageSeq, work.messageSeq),
        ),
      )
      .innerJoin(
        juniorThreads,
        and(
          eq(juniorThreads.threadId, work.childId),
          eq(juniorThreads.parentThreadId, work.leadId),
          isNull(juniorThreads.transcriptPurgedAt),
        ),
      )
      .leftJoin(
        annotations,
        and(
          eq(annotations.threadId, work.childId),
          eq(annotations.kind, "object"),
        ),
      )
      .where(and(eq(work.leadId, leadId), eq(requests.status, "open"))),
    db
      .select({ status: threadStatusColumn(juniorThreads) })
      .from(juniorThreads)
      .where(eq(juniorThreads.threadId, leadId)),
  ]);
  const reactions: Record<string, string> = {};
  for (const { seq, status, reacted } of receipts) {
    // The transcript shows Junior's stored reaction in place of ✅.
    if (status === "stopped" || (status === "done" && reacted)) continue;
    reactions[seq] = status === "open" ? "👀" : status === "failed" ? "❌" : "✅";
  }
  if (!receipts.some((request) => request.status === "open"))
    return { reactions, work: undefined };
  const children = new Map(linked.map((row) => [row.childId, row.status]));
  const working = [...children].flatMap(([id, status]) =>
    status === "working" ? [id] : [],
  );
  if (thread?.status === "working") working.push(leadId);
  return {
    reactions,
    work: {
      children,
      linked,
      status: receipts.some((row) => row.status === "open" && row.waiting)
        ? ("needs_input" as const)
        : (thread?.status ?? "idle"),
      phrase: await currentProgress(db, working),
    },
  };
}

/** Use the cached Annotations already resolved for this viewer. */
export function leadReport(
  { reactions, work }: Awaited<ReturnType<typeof readLeadState>>,
  visible: readonly LiveAnnotation[],
): NonNullable<ThreadDetailReport["lead"]> {
  return {
    reactions,
    ...(work
      ? {
          statusLine: progress(
            work.children,
            work.status,
            openChangeStatus(work.linked, visible),
            work.phrase,
          ),
        }
      : undefined),
  };
}
