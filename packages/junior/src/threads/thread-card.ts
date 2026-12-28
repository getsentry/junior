import type { ObjectAnnotation } from "@sentry/junior-plugin-api";
import type { ActorIdentity } from "@/chat/identities/schema/actor-identity";
import type { ThreadSummaryReport } from "@/threads/schema/thread";
import {
  MAX_FACT_CHARS,
  MAX_LABEL_CHARS,
  personName,
} from "@/chat/object-cards/cards";

const threadStates = {
  done: "done",
  failed: "failed",
  idle: "idle",
  needs_input: "needs input",
  stopped: "stopped",
  working: "working",
} satisfies Record<ThreadSummaryReport["status"], string>;

export function threadCardStatus(
  summary: Pick<ThreadSummaryReport, "archivedAt" | "status">,
): string {
  return summary.archivedAt ? "archived" : threadStates[summary.status];
}

export function threadObjectCard(args: {
  description?: string | undefined;
  participants: readonly ActorIdentity[];
  summary: Pick<
    ThreadSummaryReport,
    "archivedAt" | "threadId" | "displayTitle" | "lastSeenAt" | "status"
  >;
  url: string;
}): ObjectAnnotation {
  const { summary } = args;
  const participants = args.participants
    .flatMap((person) => personName(person)?.slice(0, MAX_FACT_CHARS) ?? [])
    .slice(0, 5);
  return {
    kind: "object",
    objectType: "conversation",
    key: summary.threadId.slice(0, 256),
    label: summary.displayTitle.slice(0, MAX_LABEL_CHARS),
    title: summary.displayTitle.slice(0, 512),
    url: args.url,
    status: threadCardStatus(summary),
    ...(args.description
      ? { description: args.description.slice(0, 4000) }
      : undefined),
    facts: {
      type: "conversation",
      ...(participants.length > 0 ? { participants } : undefined),
      lastActivityAt: summary.lastSeenAt,
    },
  };
}
