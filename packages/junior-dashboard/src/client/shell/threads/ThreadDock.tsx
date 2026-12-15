import type { ComponentProps } from "react";

import { useDashboardCoreData } from "../../api";
import {
  ThreadArchivedDock,
  ThreadJoinDock,
  ThreadPageDock,
  ThreadReadOnlyDock,
} from "../../threads/ThreadPageDock";
import type { TranscriptViewMode } from "../../threads/transcriptRenderModel";
import { isSpaceRoot } from "../../spaces/spaceRoot";

export function ThreadDock(
  props: ComponentProps<typeof ThreadPageDock> & {
    canReply: boolean;
    joining: boolean;
    onEngage(): void;
    onJoin(): void;
    onRestore?: (() => void) | undefined;
    restoring: boolean;
    view: TranscriptViewMode;
  },
) {
  const {
    canReply,
    joining,
    onEngage,
    onJoin,
    onRestore,
    restoring,
    view,
    ...dock
  } = props;
  const viewerEmail = useDashboardCoreData().data?.me.user.email;
  if (canReply && onRestore) {
    return (
      <ThreadArchivedDock
        notice={
          isSpaceRoot(dock.detail.data)
            ? "This Space is archived."
            : "This thread is archived."
        }
        onRestore={onRestore}
        restoring={restoring}
      />
    );
  }
  if (canReply) {
    return (
      <div
        className="contents"
        onFocusCapture={onEngage}
        onPointerDownCapture={onEngage}
      >
        <ThreadPageDock {...dock} />
      </div>
    );
  }
  const data = dock.detail.data;
  if (view === "rich" && data && data.kind !== "task") {
    if (data.joined === false) {
      return <ThreadJoinDock joining={joining} onJoin={onJoin} />;
    }
    const left =
      viewerEmail !== undefined &&
      data.actorIdentity?.email?.toLowerCase() === viewerEmail.toLowerCase();
    return (
      <ThreadReadOnlyDock
        notice={
          data.visibility === "public"
            ? "Join the thread this one started from to reply."
            : left
              ? "You left. A participant can invite you back."
              : "Only participants can reply to a private thread."
        }
      />
    );
  }
  return null;
}
