import { Collapsible, CollapsibleContent } from "../components/ui/collapsible";
import { cn } from "../styles";
import { DisplayText } from "../display-text/DisplayText";
import { InboxItemChangeRow } from "../inbox/InboxItemChangeRow";
import { messageRawText } from "./transcriptRenderModel";
import { HighlightText, useTranscriptSearch } from "./transcriptSearch";
import { RedactedMarker } from "./TranscriptRedacted";
import type { TranscriptViewMessage } from "../types";
import { useTranscriptRowOpen } from "./TranscriptRows";
import { TranscriptSummaryTrigger } from "./TranscriptSummary";
import { SourceMark } from "./SourceMark";
import { eventMessageSource } from "./transcriptSource";
import { formatMessageTimestamp } from "../time";

/** Heading for several Events that arrived in one message. */
function batchSummary(
  events: readonly { label?: string | undefined }[],
): string {
  // Name the resource only when every Event is about it.
  const label = events[0]?.label;
  const shared = label && events.every((event) => event.label === label);
  return `${events.length} events${shared ? ` · ${label}` : ""}`;
}

type BatchLine = { count: number; eventType: string; text: string };

/**
 * Merge Events with the same type and summary into one line with a count, in
 * first-seen order. A provider can send one Event per check suite, so a batch
 * can repeat one line dozens of times.
 */
function batchLines(
  events: readonly { eventType: string; trustedSummary?: string | undefined }[],
): BatchLine[] {
  const lines = new Map<string, BatchLine>();
  for (const event of events) {
    const text = event.trustedSummary ?? event.eventType;
    const key = `${event.eventType}\n${text}`;
    const line = lines.get(key);
    if (line) line.count += 1;
    else lines.set(key, { count: 1, eventType: event.eventType, text });
  }
  return [...lines.values()];
}

/** Render an Event Message whose heading expands its full text. */
export function TranscriptEventView(props: {
  conversationId: string;
  message: TranscriptViewMessage;
  /** Keeps the text open while the row unmounts outside the viewport. */
  openKey?: string;
}) {
  const { active: searchActive } = useTranscriptSearch();
  const [open, setOpen] = useTranscriptRowOpen(props.openKey);
  const text = messageRawText(props.message);
  const redacted = props.message.parts.some(
    (part) => part.type === "text" && part.redacted,
  );
  const events = props.message.events ?? [];
  const mentions = props.message.mentions ?? [];
  const isBatch = events.length > 1;
  const source = eventMessageSource(props.message);
  const timestamp = formatMessageTimestamp(props.message.timestamp);
  const summary = isBatch
    ? batchSummary(events)
    : (props.message.trustedSummary ?? props.message.eventType ?? "");
  // With text, the heading sits in the disclosure button, which cannot hold
  // links.
  const links = !text;
  // Same row shape as a structured event, so the rows of an activity group
  // line up.
  const heading = (
    <span className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-start gap-2 max-md:grid-cols-[minmax(0,1fr)]">
      <span className="flex min-w-0 flex-col gap-1">
        <span className="flex min-h-6 min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          {/* The summary names the Event. Its raw type stays on hover for
            whoever needs to match it to a webhook. */}
          <span
            className="min-w-0 break-words text-sm font-medium leading-6 text-dashboard-text"
            title={isBatch ? undefined : props.message.eventType}
          >
            <DisplayText
              inline
              links={links}
              mentions={mentions}
              text={summary}
            />
          </span>
          {source ? <SourceMark provider={source} /> : null}
        </span>
        {isBatch ? (
          <span className="flex min-w-0 flex-col gap-1" role="list">
            {batchLines(events).map((line, index) => (
              <span
                key={index}
                role="listitem"
                className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs leading-5 text-dashboard-text-muted"
              >
                <span className="min-w-0 break-words" title={line.eventType}>
                  <DisplayText
                    inline
                    links={links}
                    mentions={mentions}
                    text={line.text}
                  />
                  {/* Inside the text span, so a wrapped line keeps the count
                    at its end. */}
                  {line.count > 1 ? (
                    <span className="ml-1.5 whitespace-nowrap font-medium tabular-nums text-dashboard-text">
                      ×{line.count}
                    </span>
                  ) : null}
                </span>
              </span>
            ))}
          </span>
        ) : null}
      </span>
      {timestamp ? (
        <span className="text-xs leading-6 tabular-nums text-dashboard-text-muted max-md:hidden">
          {timestamp}
        </span>
      ) : null}
    </span>
  );

  const view = (
    <>
      {text ? (
        <Collapsible
          className="min-w-0"
          // Search holds the text open, so the heading button is off until
          // search ends.
          disabled={searchActive}
          onOpenChange={setOpen}
          open={searchActive || open}
        >
          <TranscriptSummaryTrigger flush className="block">
            {heading}
          </TranscriptSummaryTrigger>
          <CollapsibleContent hiddenUntilFound>
            <pre className="mt-2 max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-dashboard-border bg-dashboard-surface-panel px-3 py-2 font-sans text-xs leading-relaxed text-dashboard-text-muted">
              <HighlightText text={text} />
            </pre>
          </CollapsibleContent>
        </Collapsible>
      ) : (
        <>
          {heading}
          {redacted ? (
            <div className="mt-2">
              <RedactedMarker />
            </div>
          ) : null}
        </>
      )}
    </>
  );

  // A relay of a person change shows as its change row, like the person's
  // own message, not as an Event line. A message with changes lists its own
  // Events in `events`, so with none it only records changes.
  const changes = props.message.reviewItemChanges ?? [];
  const onlyChanges = changes.length > 0 && events.length === 0;
  return (
    <div className="min-w-0 font-sans text-xs">
      {onlyChanges ? null : view}
      {changes.length ? (
        <div className={cn("grid min-w-0 gap-2", !onlyChanges && "mt-2")}>
          {changes.map((record, index) => (
            <InboxItemChangeRow
              conversationId={props.conversationId}
              fallback={onlyChanges && changes.length === 1 ? view : null}
              key={index}
              record={record}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}
