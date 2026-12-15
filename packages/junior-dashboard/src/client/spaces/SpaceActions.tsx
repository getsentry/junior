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
import { threadDetailQueryKey, type ThreadSnapshot } from "../threads/queries";
import { DashboardApiError } from "../http";
import { inboxViewPath } from "../inbox/inboxModel";
import { threadIdFromPath } from "../shell/inboxMobileHeader";
import { useArchiveSpace, useLeaveSpace } from "./queries";
import { spacePath } from "./spaceRoutes";

const SpaceFormDialog = lazy(() =>
  import("./SpaceFormDialog").then((module) => ({
    default: module.SpaceFormDialog,
  })),
);

export function useSpaceActions(space: SpaceReport | undefined) {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const toast = useToastManager();
  const leaveSpace = useLeaveSpace();
  const archive = useArchiveSpace();
  const [editing, setEditing] = useState(false);
  const [confirmArchive, setConfirmArchive] = useState(false);
  const queryClient = useQueryClient();
  const pageInSpace = (spaceId: string) => {
    if (pathname === spacePath(spaceId)) return true;
    const threadId = threadIdFromPath(pathname);
    return (
      threadId !== undefined &&
      queryClient.getQueryData<ThreadSnapshot>(threadDetailQueryKey(threadId))
        ?.space?.id === spaceId
    );
  };
  const notLoaded = () => {
    toast.add({
      priority: "high",
      title: "The Space has not loaded",
      type: "error",
    });
  };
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
  const setArchived = (archived: boolean) => {
    if (!space) return notLoaded();
    if (archived) setConfirmArchive(true);
    else saveArchive(space, false);
  };
  const toggleArchive = () => setArchived(!space?.archivedAt);
  return {
    archive: setArchived,
    edit: () => (space ? setEditing(true) : notLoaded()),
    leave,
    pending: { archive: archive.isPending },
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
                This stops and archives every thread in the Space, for everyone.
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
