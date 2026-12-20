import {
  threadEventPageSchema,
  type ThreadReportEvent,
  type InboxItemPayload,
} from "@sentry/junior/api/schema";
import { useQuery } from "@tanstack/react-query";
import { createContext, use } from "react";

import { agentNamePossessive } from "../agentName";
import { ClampedDisplayText } from "../display-text/DisplayText";
import { fetchDashboardJson } from "../http";
import { itemThreadId } from "./inboxItemFormat";

type TurnMessage = Pick<ThreadReportEvent, "mentions"> & {
  messageId: string;
  text: string;
};

function turnLastMessage(
  events: readonly ThreadReportEvent[],
  turnId: string,
): TurnMessage | undefined {
  let inTurn = false;
  let message: ThreadReportEvent | undefined;
  for (const event of events) {
    const { data } = event;
    if (data.type === "turn_lifecycle" && data.turnId === turnId) {
      if (data.state !== "started") break;
      inTurn = true;
    } else if (data.type === "turn_lifecycle" && inTurn) {
      break;
    } else if (inTurn && data.type === "message" && data.role === "assistant") {
      message = event;
    }
  }
  if (message?.data.type !== "message") return undefined;
  const text = message.data.text?.trim();
  return text
    ? { mentions: message.mentions, messageId: message.data.messageId, text }
    : undefined;
}

export const TranscriptEvents = createContext<
  readonly ThreadReportEvent[] | undefined
>(undefined);

export function useInboxItemTurnMessage(
  item: InboxItemPayload,
): TurnMessage | undefined {
  const threadId = itemThreadId(item);
  const turnId = item.addedByTurnId;
  const transcriptEvents = use(TranscriptEvents);
  const { data: read } = useQuery({
    enabled: Boolean(!transcriptEvents && threadId && turnId),
    queryKey: ["dashboard", "conversation-turn", threadId, turnId],
    queryFn: ({ signal }) =>
      fetchDashboardJson(
        threadEventPageSchema,
        `/api/threads/${encodeURIComponent(threadId!)}/events?${new URLSearchParams({ turn: turnId! })}`,
        signal,
      ),
    retry: false,
    select: (page) => turnLastMessage(page.events, turnId!),
    staleTime: 60_000,
  });
  return transcriptEvents && turnId
    ? turnLastMessage(transcriptEvents, turnId)
    : read;
}

export function InboxItemTurnMessage(props: { item: InboxItemPayload }) {
  const message = useInboxItemTurnMessage(props.item);
  if (!message) return null;
  const label = `${agentNamePossessive()} message`;
  return (
    <section
      aria-label={label}
      className="grid min-w-0 gap-1 border-l-2 border-dashboard-border pl-3"
    >
      <span className="text-xs text-dashboard-text-muted">{label}</span>
      <ClampedDisplayText
        className="max-w-[80ch] leading-6"
        label={label}
        lines={12}
        mentions={message.mentions}
        text={message.text}
      />
    </section>
  );
}

export function ReplyNoticeText(props: {
  item: InboxItemPayload;
  label: string;
  preview: string;
}) {
  const reply = useInboxItemTurnMessage(props.item);
  return (
    <ClampedDisplayText
      className="max-w-[80ch] leading-6"
      label={props.label}
      lines={reply ? 12 : 4}
      mentions={reply ? reply.mentions : props.item.mentions}
      text={reply?.text ?? props.preview}
    />
  );
}
