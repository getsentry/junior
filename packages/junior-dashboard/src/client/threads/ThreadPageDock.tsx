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

export function ThreadPageDock(props: {
  threadId: string;
  detail: ThreadData;
  focusRequest?: ReplyFocusRequest;
  hasNewerPage: boolean;
  live: boolean;
  onFocusRequestDone(key: string): void;
  onOpenTask(target: ThreadDrawerTarget): void;
  onPinRequest(): void;
  placeholder?: string | undefined;
  ref: Ref<Pick<ThreadComposerHandle, "appendText" | "focus">>;
}) {
  const { detail } = props;
  const mailboxCommittedIds = useMemo(
    () => committedMessageIds(detail.data?.events),
    [detail.data?.events],
  );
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
      committedMessageIds={mailboxCommittedIds}
      focusRequest={props.focusRequest}
      conversation={composerConversation}
      hasChildAgents={Boolean(detail.data.childAgentTotals?.count)}
      onOpenTask={props.onOpenTask}
      onFocusRequestDone={props.onFocusRequestDone}
      onPinRequest={props.onPinRequest}
      pendingAuthorization={detail.pendingAuthorization}
      pendingGeneratedAtRef={pendingGeneratedAtRef}
      pendingMessages={detail.pendingMessages}
      placeholder={props.placeholder}
      ref={props.ref}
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
