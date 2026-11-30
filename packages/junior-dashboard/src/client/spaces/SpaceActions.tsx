import { lazy, Suspense, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useLocation, useNavigate } from "react-router";
import type { SpaceReport } from "@sentry/junior/api/schema";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
} from "../components/ui/alert-dialog";
import { ContextMenuItem } from "../components/ui/context-menu";
import { useToastManager } from "../components/ui/toast";
import {
  conversationDetailQueryKey,
  type ConversationSnapshot,
} from "../conversations/queries";
import { DashboardApiError } from "../http";
import { inboxViewPath } from "../inbox/inboxModel";
import { conversationIdFromPath } from "../shell/inboxMobileHeader";
import { useArchiveSpace, useLeaveSpace, useUpdateSpace } from "./queries";
import { spacePath } from "./spaceRoutes";

// The form opens only after a click, so it loads with the first open
// instead of with every page.
const SpaceFormDialog = lazy(() =>
  import("./SpaceFormDialog").then((module) => ({
    default: module.SpaceFormDialog,
  })),
);

/**
 * A member's Space actions: edit, rename, archive or restore the Space, or
 * leave it. The pane renders `rows` in a Space's menu, and a Lead's
 * Conversation menu calls the actions. The caller renders `dialogs` once.
 * Without a Space, the actions say that it has not loaded.
 */
export function useSpaceActions(space: SpaceReport | undefined) {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const toast = useToastManager();
  const leaveSpace = useLeaveSpace();
  const archive = useArchiveSpace();
  const update = useUpdateSpace();
  const [editing, setEditing] = useState(false);
  const [confirmArchive, setConfirmArchive] = useState(false);
  const queryClient = useQueryClient();
  // Whether the open page shows the Space or a Conversation in it. Read it
  // before a leave, which drops the cached details of a private Space.
  const pageInSpace = (spaceId: string) => {
    if (pathname === spacePath(spaceId)) return true;
    const conversationId = conversationIdFromPath(pathname);
    return (
      conversationId !== undefined &&
      queryClient.getQueryData<ConversationSnapshot>(
        conversationDetailQueryKey(conversationId),
      )?.space?.id === spaceId
    );
  };
  // A Lead's menu acts on its Space, which can still be loading or fail to
  // load. Say so instead of acting on the Conversation.
  const notLoaded = () => {
    toast.add({
      priority: "high",
      title: "The Space has not loaded",
      type: "error",
    });
  };
  // Leaving hides the menu, which drops `mutate` callbacks, so this waits
  // on the promise. A private Space is not readable after the viewer leaves.
  const leave = () => {
    if (!space) return notLoaded();
    const leavesPage = space.visibility === "private" && pageInSpace(space.id);
    void leaveSpace.mutateAsync(space).then(
      () => {
        if (leavesPage)
          void navigate(inboxViewPath("inbox"), { replace: true });
      },
      (error: Error) =>
        toast.add({
          description:
            error instanceof DashboardApiError ? error.apiError : undefined,
          priority: "high",
          title: "Could not leave the Space",
          type: "error",
        }),
    );
  };
  // An archive or restore writes every Conversation in the Space, which can
  // take a while, so a toast shows until it is done. The Space's pane row
  // unmounts when it archives, so this waits on the promise.
  const saveArchive = (target: SpaceReport, archived: boolean) => {
    const id = `space-archive:${target.id}`;
    toast.add({
      description: target.name,
      id,
      title: archived ? "Archiving Space…" : "Restoring Space…",
      type: "loading",
    });
    void archive.mutateAsync({ archived, spaceId: target.id }).then(
      () => toast.close(id),
      (error: Error) =>
        toast.update(id, {
          description:
            error instanceof DashboardApiError ? error.apiError : target.name,
          priority: "high",
          title: archived
            ? "Could not archive the Space"
            : "Could not restore the Space",
          type: "error",
        }),
    );
  };
  // Archiving asks first, because it stops every Conversation in the Space.
  const setArchived = (archived: boolean) => {
    if (!space) return notLoaded();
    if (archived) setConfirmArchive(true);
    else saveArchive(space, false);
  };
  const toggleArchive = () => setArchived(!space?.archivedAt);
  return {
    /**
     * Takes the state that the caller's row shows, so a stale row does not
     * undo the latest change.
     */
    archive: setArchived,
    leave,
    /** The Space's name, or the one being saved. */
    name:
      (update.isPending ? update.variables?.name : undefined) ?? space?.name,
    pending: { archive: archive.isPending },
    /** A Space and its Lead share one name. */
    rename: (name: string) => {
      if (!space) return notLoaded();
      update.mutate(
        // Only the name, so a stale description does not overwrite a newer
        // one.
        { name, spaceId: space.id },
        {
          onError: (error) =>
            toast.add({
              description:
                error instanceof DashboardApiError ? error.apiError : undefined,
              priority: "high",
              title: "Could not rename the Space",
              type: "error",
            }),
        },
      );
    },
    rows: space ? (
      <>
        <ContextMenuItem onClick={() => setEditing(true)}>
          Edit Space
        </ContextMenuItem>
        <ContextMenuItem disabled={archive.isPending} onClick={toggleArchive}>
          {space.archivedAt ? "Restore Space" : "Archive Space"}
        </ContextMenuItem>
        <ContextMenuItem disabled={leaveSpace.isPending} onClick={leave}>
          Leave Space
        </ContextMenuItem>
      </>
    ) : null,
    dialogs: space ? (
      <>
        {editing ? (
          <Suspense fallback={null}>
            <SpaceFormDialog onClose={() => setEditing(false)} space={space} />
          </Suspense>
        ) : null}
        {confirmArchive ? (
          <AlertDialog
            open
            onOpenChange={(open) => {
              if (!open) setConfirmArchive(false);
            }}
          >
            <AlertDialogContent>
              <AlertDialogTitle>Archive {space.name}?</AlertDialogTitle>
              <AlertDialogDescription>
                This stops and archives every conversation in the Space, for
                everyone.
              </AlertDialogDescription>
              <AlertDialogFooter>
                <AlertDialogCancel>Cancel</AlertDialogCancel>
                <AlertDialogAction
                  onClick={() => {
                    setConfirmArchive(false);
                    saveArchive(space, true);
                  }}
                >
                  Archive
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        ) : null}
      </>
    ) : null,
  };
}
