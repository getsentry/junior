import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  conversationInviteResponseSchema,
  type ActorIdentity,
  type ConversationDetailReport,
  type UserSearchResult,
} from "@sentry/junior/api/schema";

import { ActorAvatar } from "../components/ActorAvatar";
import { participantName } from "../components/ParticipantAvatarStack";
import { PeoplePicker } from "../components/PeoplePicker";
import { Button } from "../components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogTitle,
} from "../components/ui/dialog";
import { post } from "../http";
import { conversationDetailQueryKey } from "./queries";

/**
 * Say who can read the Conversation. Only Participants read a private one,
 * and the API refuses their Invite only when its Slack channel decides.
 */
function accessText(detail: ConversationDetailReport): string {
  if (detail.visibility === "public") return "Anyone can read it.";
  return detail.canInvite
    ? "Only its Participants can read it."
    : "Its Slack channel decides who can read it.";
}

/**
 * Show who can read a Conversation and everyone in it. With `invitable`, the
 * people picker at the top Invites more people, and the dialog stays open
 * so the list shows them.
 */
export function ParticipantsDialog(props: {
  conversationId: string;
  detail: ConversationDetailReport | undefined;
  invitable: boolean;
  onClose(): void;
  participants: readonly ActorIdentity[];
}) {
  const queryClient = useQueryClient();
  // A new key clears the picker after each Invite.
  const [pickerKey, setPickerKey] = useState(0);
  const invite = async (user: UserSearchResult) => {
    await post(
      conversationInviteResponseSchema,
      `/api/conversations/${encodeURIComponent(props.conversationId)}/invites`,
      { userId: user.userId },
    );
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogContent>
        <div className="grid gap-1">
          <DialogTitle>Participants</DialogTitle>
          {props.detail ? (
            <p className="m-0 text-dashboard-text-muted">
              {accessText(props.detail)}
            </p>
          ) : null}
        </div>
        {props.invitable ? (
          <PeoplePicker
            add={invite}
            key={pickerKey}
            label="Invite people"
            memberLabel="Participant"
            onCancel={props.onClose}
            onDone={() => {
              setPickerKey((key) => key + 1);
              void queryClient.invalidateQueries({
                queryKey: conversationDetailQueryKey(props.conversationId),
              });
            }}
            submitLabel="Invite"
            target={{ conversationId: props.conversationId }}
          />
        ) : null}
        <ul aria-label="Participants" className="m-0 grid list-none p-0">
          {props.participants.map((participant, index) => (
            <li
              className="flex min-h-11 min-w-0 items-center gap-2.5 py-1"
              key={participant.email ?? index}
            >
              <ActorAvatar
                imageUrl={participant.avatarUrl}
                name={participantName(participant)}
                size="detail"
              />
              <span className="grid min-w-0 flex-1">
                <span className="truncate">{participantName(participant)}</span>
                {participant.email &&
                participant.email !== participantName(participant) ? (
                  <span className="truncate text-xs text-dashboard-text-muted">
                    {participant.email}
                  </span>
                ) : null}
              </span>
            </li>
          ))}
        </ul>
        <DialogFooter>
          <DialogClose render={<Button variant="outline">Close</Button>} />
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
