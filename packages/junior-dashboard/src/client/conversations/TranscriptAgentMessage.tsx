import {
  ArrowDownLeft,
  ArrowUpRight,
  Check,
  CircleAlert,
  Clock3,
  StickyNote,
} from "lucide-react";
import { useContext } from "react";
import { Link } from "react-router";

import { PersonReference } from "../components/PersonReference";
import { Spinner } from "../components/ui/spinner";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "../components/ui/tooltip";
import { ClampedDisplayText } from "../display-text/DisplayText";
import { personFromActor } from "../person";
import { cn } from "../styles";
import type { ConversationTranscript, TranscriptViewMessage } from "../types";
import {
  agentMessageConversationTitle,
  receivedAgentMessage,
  type AgentMessage,
  type AgentMessageDelivery,
} from "./agentMessage";
import { usePrefetchConversation } from "./conversationPrefetch";
import { conversationPath } from "./conversationRoutes";
import { FeedThreads } from "./feedThreads";
import { TranscriptRailEvent } from "./TranscriptRailEvent";
import { RedactedMarker } from "./TranscriptRedacted";
import { TranscriptTimestamp } from "./TranscriptTimestamp";

// The same marks as a person's pending message: a clock while it waits, a
// spinner while it sends, and an alert when it fails.
const deliveryMarks: Record<
  AgentMessageDelivery,
  { icon: typeof Check | typeof Spinner; label: string; tooltip?: string }
> = {
  delivered: {
    icon: Check,
    label: "Delivered",
    tooltip: "Delivered: the other agent started work on it",
  },
  noted: {
    icon: StickyNote,
    label: "Saved as a note",
    tooltip:
      "Saved as a note: the other agent is stopped, so it started no work",
  },
  queued: {
    icon: Clock3,
    label: "Queued",
    tooltip: "Queued: the other agent reads it after its current work",
  },
  refused: { icon: CircleAlert, label: "Refused" },
  sending: { icon: Spinner, label: "Sending" },
};

/**
 * Show one message between two agents as a compact row: which way it went,
 * the person a received one was sent for, the other Conversation linked by
 * its title, what happened to a sent one and why a refused one did not go,
 * and the text, clamped when long. A sent and a
 * received message share it, so they read as a pair.
 */
export function TranscriptAgentMessage(props: {
  conversation: ConversationTranscript;
  message: AgentMessage;
  timestamp?: number | undefined;
}) {
  const { message } = props;
  const sent = message.direction === "sent";
  const title = useAgentMessageConversationTitle(props.conversation, message);
  const person = personFromActor(message.actor);
  const label = `${sent ? "Message to" : "Message from"} ${
    person ? `${person.name} via ` : ""
  }${title}`;
  return (
    <TranscriptRailEvent
      icon={sent ? ArrowUpRight : ArrowDownLeft}
      kind="agent_message"
    >
      <div aria-label={label} className="grid min-w-0 gap-0.5" role="group">
        <div className="flex min-h-6 min-w-0 items-center gap-1.5 font-sans text-xs text-dashboard-text-muted">
          {person ? (
            <>
              <span className="min-w-0 max-w-[40%] shrink-0 truncate font-medium text-dashboard-text">
                <PersonReference person={person} />
              </span>
              <span className="shrink-0">via</span>
            </>
          ) : (
            <span className="shrink-0">{sent ? "To" : "From"}</span>
          )}
          {message.conversationId ? (
            <ConversationLink id={message.conversationId} title={title} />
          ) : (
            <span className="min-w-0 truncate font-medium text-dashboard-text">
              {title}
            </span>
          )}
          <span className="ml-auto flex shrink-0 items-center gap-1.5 pl-2 tabular-nums text-dashboard-text-faint">
            {message.delivery ? (
              <DeliveryMark delivery={message.delivery} />
            ) : null}
            <TranscriptTimestamp value={props.timestamp} />
          </span>
        </div>
        {message.reason ? (
          <p
            className="m-0 line-clamp-2 font-sans text-xs text-dashboard-text-muted"
            title={message.reason}
          >
            {message.reason}
          </p>
        ) : null}
        {message.text === undefined ? (
          <RedactedMarker />
        ) : (
          <ClampedDisplayText
            className="text-sm leading-6 text-dashboard-text"
            label={label}
            lines={4}
            text={message.text}
          />
        )}
      </div>
    </TranscriptRailEvent>
  );
}

/** Show an Event message that another agent sent as its message row. */
export function TranscriptReceivedAgentMessage(props: {
  conversation: ConversationTranscript;
  message: TranscriptViewMessage;
}) {
  const message = receivedAgentMessage(props.message);
  return message ? (
    <TranscriptAgentMessage
      conversation={props.conversation}
      message={message}
      timestamp={props.message.timestamp}
    />
  ) : null;
}

function ConversationLink(props: { id: string; title: string }) {
  const prefetch = usePrefetchConversation(props.id);
  return (
    <Link
      {...prefetch}
      className="min-w-0 truncate font-medium text-dashboard-text no-underline hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-dashboard-focus"
      to={conversationPath(props.id)}
    >
      {props.title}
    </Link>
  );
}

/**
 * The other Conversation's own title when the feed lists it, as the sidebar
 * does. Otherwise the name that this transcript recorded for it.
 */
function useAgentMessageConversationTitle(
  conversation: ConversationTranscript,
  message: AgentMessage,
): string {
  const feedThreads = useContext(FeedThreads);
  // A refused message has no target id, but its `to` can be one.
  const id =
    message.conversationId ??
    (message.delivery === "refused" ? message.to : undefined);
  return (
    (id ? feedThreads.get(id)?.displayTitle : undefined) ??
    agentMessageConversationTitle(conversation, message)
  );
}

/** What happened to a sent message, as an icon that names it on hover. */
function DeliveryMark(props: { delivery: AgentMessageDelivery }) {
  const mark = deliveryMarks[props.delivery];
  const Icon = mark.icon;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            aria-label={mark.label}
            className={cn(
              "inline-flex",
              props.delivery === "refused" && "text-rose-300",
            )}
            role="img"
          />
        }
      >
        <Icon aria-hidden="true" className="size-3.5" strokeWidth={2.2} />
      </TooltipTrigger>
      <TooltipContent size="compact">
        {mark.tooltip ?? mark.label}
      </TooltipContent>
    </Tooltip>
  );
}
