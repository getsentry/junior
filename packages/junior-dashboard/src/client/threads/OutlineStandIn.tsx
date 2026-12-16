import { transcriptScrollClassName } from "./ChatLayout";
import { TranscriptMessageView } from "./TranscriptMessageView";
import { TranscriptRow, TranscriptRows } from "./TranscriptRows";
import type { ThreadOutlineItem } from "./threadOutlineItems";
import type { ThreadTranscript } from "../types";
import { cn } from "../styles";

export function OutlineStandIn(props: {
  conversation: ThreadTranscript;
  item: ThreadOutlineItem;
  onDismiss(): void;
  topPx: number;
}) {
  const { item } = props;
  return (
    <div
      aria-hidden="true"
      className={cn(
        transcriptScrollClassName,
        "absolute inset-0 z-10 overflow-hidden bg-background",
      )}
      data-outline-stand-in={item.seq}
      onTouchStart={props.onDismiss}
      onWheel={props.onDismiss}
    >
      <div
        className="mx-auto w-full max-w-[52.5rem]"
        inert
        style={{ paddingTop: props.topPx }}
      >
        <TranscriptRows>
          <TranscriptRow>
            <TranscriptMessageView
              conversation={props.conversation}
              message={{
                ...item.author,
                parts: [{ text: item.title, type: "text" }],
                role: "user",
                sourceSeq: item.seq,
                ...(item.timestamp === undefined
                  ? undefined
                  : { timestamp: item.timestamp }),
              }}
            />
          </TranscriptRow>
          {item.reply ? (
            <TranscriptRow>
              <TranscriptMessageView
                conversation={props.conversation}
                message={{
                  parts: [{ text: item.reply, type: "text" }],
                  role: "assistant",
                  sourceSeq: item.seq,
                  ...(item.timestamp === undefined
                    ? undefined
                    : { timestamp: item.timestamp }),
                }}
              />
            </TranscriptRow>
          ) : null}
        </TranscriptRows>
      </div>
    </div>
  );
}
