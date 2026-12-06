import { useMutation, useQueryClient } from "@tanstack/react-query";
import { publishConversationResponseSchema } from "@sentry/junior/api/schema";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
} from "../components/ui/alert-dialog";
import { DashboardApiError, post } from "../http";
import { invalidateConversationFeeds } from "./conversationFeedCache";
import { conversationDetailQueryKey } from "./queries";

/**
 * Confirm making a private conversation public. It is one-way, and it
 * unlinks the conversation from its Slack thread for good.
 */
export function PublishConversationDialog(props: {
  conversationId: string;
  /** The conversation has a Slack thread, which it leaves. */
  slackThread: boolean;
  onClose(): void;
}) {
  const queryClient = useQueryClient();
  const publish = useMutation({
    mutationFn: () =>
      post(
        publishConversationResponseSchema,
        `/api/conversations/${encodeURIComponent(props.conversationId)}/publish`,
        {},
      ),
    onSuccess: async () => {
      props.onClose();
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: conversationDetailQueryKey(props.conversationId),
        }),
        invalidateConversationFeeds(queryClient),
      ]);
    },
  });
  const error = publish.error
    ? (publish.error instanceof DashboardApiError && publish.error.apiError) ||
      "Could not make it public."
    : undefined;
  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        // Stay open until the request settles, so its result shows here.
        if (!open && !publish.isPending) props.onClose();
      }}
    >
      <AlertDialogContent>
        <AlertDialogTitle>Make this conversation public?</AlertDialogTitle>
        <AlertDialogDescription>
          Anyone in your organization can read it, with its full history, and
          join it. You can't make it private again.
        </AlertDialogDescription>
        {props.slackThread ? (
          <AlertDialogDescription>
            It is also unlinked from its Slack thread for good. The thread gets
            a notice, and a new mention there starts a new conversation.
          </AlertDialogDescription>
        ) : null}
        {error ? (
          <p className="m-0 text-sm text-destructive" role="alert">
            {error}
          </p>
        ) : null}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={publish.isPending}>
            Cancel
          </AlertDialogCancel>
          <AlertDialogAction
            disabled={publish.isPending}
            onClick={() => publish.mutate()}
          >
            Make public
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
