import { getDashboardAgentName } from "../agentName";
import { ChevronRight } from "lucide-react";
import { Link } from "react-router";
import { inboxItemIdFromToolCall } from "../inbox/inboxItemFormat";
import type {
  ThreadTranscript,
  TranscriptViewMessage,
  TranscriptViewSubagentPart,
} from "../types";
import { threadPath } from "./threadRoutes";
import type { RenderedTranscriptEntry } from "./transcriptRenderModel";

/** Show public Messages and cards in the Lead's chat. */
export function leadChatEntries(entries: RenderedTranscriptEntry[]) {
  return entries.filter((entry) => {
    if (entry.kind === "failure" || entry.kind === "attachments_delivered")
      return true;
    if (entry.kind === "tool")
      return Boolean(inboxItemIdFromToolCall(entry.part));
    if (entry.kind !== "message") return false;
    const message = entry.message;
    return (
      !message.eventType &&
      !message.quiet &&
      !message.context &&
      !message.reviewItemChanges?.length &&
      (message.role === "user" ||
        (message.role === "assistant" &&
          Boolean(message.messageId || message.postedTo)))
    );
  });
}

/** Fold child updates into one row under the last Message. */
export function LeadWork(props: {
  messages: TranscriptViewMessage[];
  lead: NonNullable<ThreadTranscript["lead"]>;
  open: (part: TranscriptViewSubagentPart) => void;
}) {
  const children = new Map<string, TranscriptViewSubagentPart>();
  for (const message of props.messages) {
    for (const part of message.parts) {
      if (part.type === "subagent") children.set(part.childThreadId, part);
    }
  }
  const status = props.lead.statusLine && (
    <span role="status" className="truncate" title={props.lead.statusLine}>
      <span className={children.size ? "hidden sm:inline" : undefined}>
        {getDashboardAgentName()} ·{" "}
      </span>
      {props.lead.statusLine}
    </span>
  );
  if (!children.size && !status) return null;
  return (
    <div className="mt-2 min-w-0 px-3 py-1 text-sm text-dashboard-text-muted">
      {children.size ? (
        <details className="group">
          <summary className="flex w-fit max-w-full cursor-pointer list-none items-center gap-1 rounded-sm hover:text-dashboard-text focus-visible:outline-2 focus-visible:outline-dashboard-focus">
            <ChevronRight
              aria-hidden
              size={14}
              className="group-open:rotate-90"
            />
            <span className="shrink-0">
              {children.size} child {children.size === 1 ? "agent" : "agents"}
            </span>
            {status ? (
              <span aria-hidden className="mx-1">
                ·
              </span>
            ) : null}
            {status}
          </summary>
          <ul className="mt-2 grid list-none gap-1 pl-5">
            {Array.from(children.values(), (part) => {
              const name = part.title ?? part.agentName ?? part.subagentKind;
              return (
                <li
                  key={part.childThreadId}
                  className="flex items-baseline justify-between gap-3"
                >
                  {part.childKind === "thread" ? (
                    <Link
                      className="truncate text-dashboard-text hover:underline"
                      to={threadPath(part.childThreadId)}
                    >
                      {name}
                    </Link>
                  ) : (
                    <button
                      type="button"
                      className="truncate text-left text-dashboard-text hover:underline"
                      onClick={() => props.open(part)}
                    >
                      {name}
                    </button>
                  )}
                  <span className="text-xs">{part.status}</span>
                </li>
              );
            })}
          </ul>
        </details>
      ) : (
        status
      )}
    </div>
  );
}
