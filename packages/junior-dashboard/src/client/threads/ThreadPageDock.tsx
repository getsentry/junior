import { useMemo, useRef, type Ref } from "react";
import { Archive, Lock } from "lucide-react";

import { Button } from "../components/ui/button";
import { StableLabel } from "../components/ui/stable-label";

import type { ThreadData } from "./queries";
import type { ThreadComposerHandle } from "./ThreadComposer";
import { committedMessageIds } from "./threadOutbox";
import { ComposerDock } from "./ComposerDock";
import type { ThreadDrawerTarget } from "./ThreadDrawer";
import { ThreadReplyFooter, type ReplyFocusRequest } from "./ThreadReplyFooter";
import { threadIsResponding } from "./transcript";

/** Render the reply composer under the transcript. The page decides who may reply. */
export function ThreadPageDock(props: {
  threadId: string;
  detail: ThreadData;
  focusRequest?: ReplyFocusRequest;
  /** True when newer transcript pages are not loaded. */
  hasNewerPage: boolean;
  live: boolean;
  onFocusRequestDone(key: string): void;
  /** Open a child Task's transcript beside the page. */
  onOpenTask(target: ThreadDrawerTarget): void;
  onPinRequest(): void;
  /** The message box's hint when it is empty. */
  placeholder?: string | undefined;
  ref: Ref<Pick<ThreadComposerHandle, "appendText" | "focus">>;
}) {
  const { detail } = props;
  // Key on the event array, not the whole detail object. Metadata-only polls
  // reuse events via structural sharing, so the footer keeps a stable id list.
  const mailboxCommittedIds = useMemo(
    () => committedMessageIds(detail.data?.events),
    [detail.data?.events],
  );
  // Cancel needs the latest mailbox watermark, but not as a render prop. Live
  // polls refresh generatedAt every 2s even when the queue is unchanged.
  const pendingGeneratedAtRef = useRef(detail.pendingGeneratedAt);
  pendingGeneratedAtRef.current = detail.pendingGeneratedAt;
  const composerConversation = useMemo(
    () => ({ threadId: props.threadId }),
    [props.threadId],
  );

  if (!detail.data) return null;
  return (
    <ThreadReplyFooter
      authors={detail.data.authors}
      threadId={props.threadId}
      // Only pass committed ids for mailbox de-dupe. The full transcript is
      // too large to re-enter the footer on every live poll while typing.
      committedMessageIds={mailboxCommittedIds}
      focusRequest={props.focusRequest}
      conversation={composerConversation}
      hasChildAgents={Boolean(detail.data.childAgentTotals?.count)}
      onOpenTask={props.onOpenTask}
      onFocusRequestDone={props.onFocusRequestDone}
      onPinRequest={props.onPinRequest}
      pendingAuthorization={detail.pendingAuthorization}
      // Keep the cancel watermark off props. Live polls refresh generatedAt
      // every 2s; a prop would bust footer memo while the reader types.
      pendingGeneratedAtRef={pendingGeneratedAtRef}
      pendingMessages={detail.pendingMessages}
      placeholder={props.placeholder}
      ref={props.ref}
      // Without live history, an inline send would never leave the
      // transcript tail. A started Turn reads a new send only later.
      // Keep those sends in the queue. An earlier inline send that
      // history does not have yet can start that Turn first. While
      // newer pages are not loaded, the transcript tail is not the
      // latest event, so a send waits in the queue too.
      sendsInline={
        detail.data.eventHistory.status === "available" &&
        !props.hasNewerPage &&
        !threadIsResponding(detail.data) &&
        detail.inlineMessages.length === 0
      }
      stoppable={props.live}
    />
  );
}

/**
 * Take the place of the composer when the reader may not post, so the
 * transcript does not just end without a reason.
 */
export function ThreadReadOnlyDock(props: { notice: string }) {
  return (
    <ComposerDock>
      <p className="m-0 flex items-center justify-center gap-1.5 rounded-lg border border-dashboard-border px-3 py-2.5 text-center text-xs text-dashboard-text-muted">
        <Lock
          aria-hidden="true"
          className="shrink-0"
          size={12}
          strokeWidth={2}
        />
        {props.notice}
      </p>
    </ComposerDock>
  );
}

/**
 * Take the place of the composer for a reader of a public root who is not a
 * Participant. Only Participants post, so they Join first.
 */
export function ThreadJoinDock(props: { joining: boolean; onJoin(): void }) {
  return (
    <ComposerDock>
      <div className="flex items-center justify-center gap-3 rounded-lg border border-dashboard-border px-3 py-2">
        <p className="m-0 text-xs text-dashboard-text-muted">
          Join this thread to reply.
        </p>
        <Button disabled={props.joining} onClick={props.onJoin}>
          <StableLabel labels={["Joining…", "Join"]}>
            {props.joining ? "Joining…" : "Join"}
          </StableLabel>
        </Button>
      </div>
    </ComposerDock>
  );
}

/**
 * Take the place of the composer for a Participant of an archived
 * Conversation, so they restore it on purpose before they post.
 */
export function ThreadArchivedDock(props: {
  notice: string;
  onRestore(): void;
  restoring: boolean;
}) {
  return (
    <ComposerDock>
      <div className="flex items-center justify-center gap-3 rounded-lg border border-dashboard-border px-3 py-2">
        <p className="m-0 flex items-center gap-1.5 text-xs text-dashboard-text-muted">
          <Archive
            aria-hidden="true"
            className="shrink-0"
            size={12}
            strokeWidth={2}
          />
          {props.notice}
        </p>
        <Button disabled={props.restoring} onClick={props.onRestore}>
          <StableLabel labels={["Restoring…", "Restore"]}>
            {props.restoring ? "Restoring…" : "Restore"}
          </StableLabel>
        </Button>
      </div>
    </ComposerDock>
  );
}
