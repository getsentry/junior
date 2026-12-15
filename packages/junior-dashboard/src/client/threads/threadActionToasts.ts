import { useCallback, useMemo } from "react";
import { MutationObserver, useQueryClient } from "@tanstack/react-query";

import { useToastManager } from "../components/ui/toast";
import { threadDisplayTitle } from "../format";
import type { Thread } from "../types";
import { archiveThreadMutationOptions } from "./threadArchive";

const ARCHIVED_TOAST_ID = "conversation-archived";
const ARCHIVE_UNDO_TIMEOUT_MS = 6_000;

function actionErrorToastId(threadId: string) {
  return `conversation-action-error:${threadId}`;
}

export function useThreadActionToasts() {
  const { add, close, update } = useToastManager();
  const queryClient = useQueryClient();

  const showActionError = useCallback(
    (conversation: Thread, title: string, retry?: () => void) => {
      const id = actionErrorToastId(conversation.id);
      add({
        ...(retry
          ? {
              actionProps: {
                children: "Retry",
                onClick: () => {
                  close(id);
                  retry();
                },
              },
            }
          : { priority: "high" }),
        description: threadDisplayTitle(conversation),
        id,
        title,
        type: "error",
      });
    },
    [add, close],
  );

  const showArchiveError = useCallback(
    (conversation: Thread, wasArchiving: boolean) => {
      showActionError(
        conversation,
        wasArchiving ? "Could not archive" : "Could not restore",
      );
    },
    [showActionError],
  );

  const clearActionError = useCallback(
    (conversation: Thread) => {
      close(actionErrorToastId(conversation.id));
    },
    [close],
  );

  const showArchived = useCallback(
    (conversation: Thread) => {
      clearActionError(conversation);
      const title = threadDisplayTitle(conversation);
      const undoLabel = `Undo archive for ${title}`;
      const undoAction = {
        "aria-label": undoLabel,
        children: "Undo",
        onClick: restore,
      };
      function restore() {
        update(ARCHIVED_TOAST_ID, {
          actionProps: {
            ...undoAction,
            children: "Restoring…",
            disabled: true,
          },
          type: "loading",
        });
        new MutationObserver(
          queryClient,
          archiveThreadMutationOptions(queryClient, conversation.id),
        )
          .mutate({
            archived: false,
            lastSeenAt: conversation.lastSeenAt,
          })
          .then(() => close(ARCHIVED_TOAST_ID), restoreFailed);
      }
      function restoreFailed() {
        let kept = false;
        update(ARCHIVED_TOAST_ID, (toast) => {
          // oxlint-disable-next-line typescript/no-unsafe-member-access
          if (toast.data?.threadId !== conversation.id) return {};
          kept = true;
          return {
            actionProps: undoAction,
            timeout: ARCHIVE_UNDO_TIMEOUT_MS,
            title: "Could not restore",
            type: "error",
          };
        });
        if (!kept) showActionError(conversation, "Could not restore");
      }
      add({
        actionProps: undoAction,
        data: { threadId: conversation.id },
        description: title,
        id: ARCHIVED_TOAST_ID,
        timeout: ARCHIVE_UNDO_TIMEOUT_MS,
        title: "Thread archived",
        type: "success",
      });
    },
    [add, clearActionError, close, queryClient, showActionError, update],
  );

  return useMemo(
    () => ({
      clearActionError,
      showActionError,
      showArchiveError,
      showArchived,
    }),
    [clearActionError, showActionError, showArchiveError, showArchived],
  );
}
