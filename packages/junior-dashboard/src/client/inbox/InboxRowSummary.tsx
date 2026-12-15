import type { OwnedObjectAnnotation } from "@sentry/junior/api/schema";

import { DisplayText } from "../display-text/DisplayText";
import { cn } from "../styles";
import type { Thread } from "../types";
import { InboxItemObjects } from "./InboxItemObjects";

export function rowSummary(conversation: Thread | undefined) {
  if (conversation?.summary)
    return { mentions: undefined, text: conversation.summary };
  const preview = conversation?.activityPreview;
  if (!preview) return undefined;
  return { mentions: preview.mentions, text: preview.text };
}

export function RowSummary(props: {
  comfortable: boolean;
  threadId: string | undefined;
  expanded: boolean;
  objects: readonly OwnedObjectAnnotation[];
  summary: NonNullable<ReturnType<typeof rowSummary>>;
}) {
  return (
    <div
      className="flex min-w-0 text-sm leading-snug text-dashboard-text-muted"
      data-summary-lines={
        props.expanded ? "all" : props.comfortable ? "2" : "1"
      }
    >
      <div
        className={cn(
          "min-w-0",
          props.expanded
            ? "line-clamp-none"
            : props.comfortable
              ? "line-clamp-2"
              : "line-clamp-1",
        )}
      >
        <InboxItemObjects cards={props.objects} threadId={props.threadId}>
          <DisplayText
            chips
            inline
            mentions={props.summary.mentions}
            paragraphs={props.expanded || props.comfortable}
            text={props.summary.text}
          />
        </InboxItemObjects>
      </div>
    </div>
  );
}
