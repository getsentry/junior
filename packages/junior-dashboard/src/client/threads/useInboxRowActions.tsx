import { useState } from "react";
import { useNavigate } from "react-router";
import { useQueryClient } from "@tanstack/react-query";

import { ContextMenuContent } from "../components/ui/context-menu";
import { threadDisplayTitle } from "../format";
import type { Thread } from "../types";
import { ContinueInSlackDialog } from "./ContinueInSlackDialog";
import { useThreadActionToasts } from "./threadActionToasts";
import { useArchiveThread } from "./threadArchive";
import { prefetchThreadDetail } from "./threadPrefetch";
import { threadPath, OPEN_EVENT_LOG_STATE } from "./threadRoutes";
import { ThreadRowMenu } from "./ThreadRowMenu";
import type { PinnedRowMove } from "./PinnedThreadOrder";
import { RenameThreadDialog } from "./RenameThreadDialog";
import { useThreadDelivery } from "./useThreadDelivery";
import { useJoinOrLeaveThread } from "./useJoinOrLeaveThread";
import { usePinThread } from "./usePinThread";
import { useRenameThread } from "./useRenameThread";

/**
 * The row actions of one Conversation in a list: pin, archive, rename,
 * Join and Leave, Slack updates, and the event log. `menu` is the context
 * menu content and `rows` its rows, for a `⋯` menu. The row renders them
 * inside each menu it has, calls `onMenuOpenChange` from each, and renders
 * `dialogs` once. Failures show as toasts. `onRowAction` runs before an
 * action that can move rows, so a held list shows the result at once.
 * `move` adds Move up and Move down, for a pin that the list can reorder.
 */
export function useInboxRowActions(
  conversation: Thread,
  options: {
    move?: PinnedRowMove | undefined;
    onRowAction?(): void;
    selected: boolean;
  },
) {
  const { clearActionError, showActionError, showArchiveError, showArchived } =
    useThreadActionToasts();
  const archive = useArchiveThread(conversation.id, {
    // Read the attempted direction from the mutation call, not the (possibly
    // already optimistically updated) conversation, so a failed archive
    // never gets mislabeled as a failed restore.
    onError: () =>
      showArchiveError(conversation, archive.variables?.archived ?? true),
    onSuccess: (archived) => {
      if (archived) showArchived(conversation);
    },
  });
  const pin = usePinThread(conversation.id, {
    onError: (pinning) =>
      showActionError(
        conversation,
        pinning ? "Could not pin" : "Could not unpin",
        () => pin.mutate(pinning),
      ),
    onSuccess: () => clearActionError(conversation),
  });
  const rename = useRenameThread(conversation.id, {
    onError: () => showActionError(conversation, "Could not rename"),
  });
  const joinOrLeave = useJoinOrLeaveThread(conversation.id, {
    onError: () => showActionError(conversation, "Could not join or leave"),
  });
  const delivery = useThreadDelivery(conversation.id, {
    onError: () =>
      showActionError(conversation, "Could not change Slack updates"),
  });
  const [renaming, setRenaming] = useState(false);
  const [continueInSlackOpen, setContinueInSlackOpen] = useState(false);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const pinned = Boolean(conversation.pinnedAt);
  const archived = Boolean(conversation.archivedAt);
  const title = threadDisplayTitle(conversation);
  const setPinned = (next: boolean) => {
    options.onRowAction?.();
    pin.mutate(next);
  };
  const toggleArchive = () => {
    options.onRowAction?.();
    archive.mutate({
      archived: !archived,
      lastSeenAt: conversation.lastSeenAt,
    });
  };
  const rows = (
    <ThreadRowMenu
      actions={{
        archive: toggleArchive,
        continueInSlack: () => setContinueInSlackOpen(true),
        delivery: (paused) => delivery.mutate(paused),
        // The page keeps its view in state, not in history. An open
        // page replaces its entry, so Back does not land on the same
        // page in the event log.
        eventLog: () => {
          void navigate(threadPath(conversation.id), {
            replace: options.selected,
            state: OPEN_EVENT_LOG_STATE,
          });
        },
        pin: setPinned,
        rename: () => setRenaming(true),
        join: (joined) => joinOrLeave.mutate(joined),
      }}
      conversation={conversation}
      conversationId={conversation.id}
      move={options.move}
      pending={{
        archive: archive.isPending,
        delivery: delivery.isPending,
        pin: pin.isPending,
        join: joinOrLeave.isPending,
      }}
    />
  );
  return {
    archived,
    dialogs: (
      <>
        {renaming ? (
          <RenameThreadDialog
            onClose={() => setRenaming(false)}
            onSave={(next) => rename.mutate(next)}
            title={title}
          />
        ) : null}
        {continueInSlackOpen ? (
          <ContinueInSlackDialog
            conversationId={conversation.id}
            onClose={() => setContinueInSlackOpen(false)}
          />
        ) : null}
      </>
    ),
    menu: <ContextMenuContent>{rows}</ContextMenuContent>,
    // The menu shows rows from the detail, so read it as a hover does.
    onMenuOpenChange: (open: boolean) => {
      if (open) void prefetchThreadDetail(queryClient, conversation.id);
    },
    pending: {
      archive: archive.isPending,
      pin: pin.isPending,
    },
    pinned,
    rows,
    setPinned,
    title,
    toggleArchive,
  };
}
