import { ArrowDownLeft, ArrowUpRight } from "lucide-react";
import { useContext } from "react";
import { Link } from "react-router";

import { PersonReference } from "../components/PersonReference";
import { ClampedDisplayText } from "../display-text/DisplayText";
import { personFromActor } from "../person";
import { cn } from "../styles";
import type { ConversationTranscript, TranscriptViewMessage } from "../types";
import {
  agentMessageConversationTitle,
  agentMessagePeer,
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

const deliveryLabels: Record<AgentMessageDelivery, string> = {
  delivered: "Delivered",
  noted: "Saved as a note",
  queued: "Queued",
  refused: "Refused",
  sending: "Sending",
};

/**
 * Show one message between two agents as a compact row: which way it went,
 * the person a received one was sent for, the other Conversation linked by
 * its title after where it lives, what happened to a sent one and why a
 * refused one did not go, and the text, clamped when long. A sent and a
 * received message share it, so they read as a pair.
 */
export function TranscriptAgentMessage(props: {
  conversation: ConversationTranscript;
  message: AgentMessage;
  timestamp?: number | undefined;
}) {
  const { message } = props;
  const sent = message.direction === "sent";
  const { location, title } = useAgentMessageConversation(
    props.conversation,
    message,
  );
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
          {location ? (
            <>
              {/* Narrow screens keep the title: it names the thread. */}
              <span className="hidden min-w-0 max-w-[30%] shrink-0 truncate sm:block">
                {location}
              </span>
              <span aria-hidden="true" className="hidden shrink-0 sm:block">
                ›
              </span>
            </>
          ) : null}
          {message.conversationId ? (
            <ConversationLink id={message.conversationId} title={title} />
          ) : (
            <span className="min-w-0 truncate font-medium text-dashboard-text">
              {title}
            </span>
          )}
          {message.delivery ? (
            <>
              <span aria-hidden="true">·</span>
              <span
                className={cn(
                  "shrink-0",
                  message.delivery === "refused" && "text-rose-300",
                )}
              >
                {deliveryLabels[message.delivery]}
              </span>
            </>
          ) : null}
          <span className="ml-auto shrink-0 pl-2 tabular-nums text-dashboard-text-faint">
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
 * does. Otherwise the name that this transcript recorded for it. Where it
 * lives comes from the API, for a Conversation outside this tree.
 */
function useAgentMessageConversation(
  conversation: ConversationTranscript,
  message: AgentMessage,
): { location?: string | undefined; title: string } {
  const feedThreads = useContext(FeedThreads);
  // A refused message has no target id, but its `to` can be one.
  const id =
    message.conversationId ??
    (message.delivery === "refused" ? message.to : undefined);
  return {
    // The API names a peer by `to` before the result sets the id.
    location: agentMessagePeer(
      conversation,
      message.conversationId ?? message.to,
    )?.location,
    title:
      (id ? feedThreads.get(id)?.displayTitle : undefined) ??
      agentMessageConversationTitle(conversation, message),
  };
}
