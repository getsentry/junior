import { Plus } from "lucide-react";
import { lazy, Suspense, useRef, useState, type ReactNode } from "react";
import type {
  ActorIdentity,
  ConversationDetailReport,
} from "@sentry/junior/api/schema";

import {
  ParticipantAvatarStack,
  participantName,
} from "../components/ParticipantAvatarStack";
import { cn } from "../styles";

// The dialog and its picker load with the first open instead of with every
// Conversation page.
const ParticipantsDialog = lazy(() =>
  import("./ParticipantsDialog").then((module) => ({
    default: module.ParticipantsDialog,
  })),
);

/**
 * The API says who may Invite. An archived Conversation is in no feed. A
 * Task has no people of its own. The API checks again.
 */
function canInvite(detail: ConversationDetailReport | undefined): boolean {
  return (
    detail?.canInvite === true && detail.kind !== "task" && !detail.archivedAt
  );
}

/**
 * Open Conversation details with one row: the Participants on the left, and
 * `trailing`, such as cost and Usage, on the right. The Participants open a
 * dialog that lists everyone and Invites more people.
 */
export function ConversationParticipants(props: {
  conversationId: string;
  detail: ConversationDetailReport | undefined;
  participants: readonly ActorIdentity[];
  trailing?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const invitable = canInvite(props.detail);
  return (
    <section aria-label="Participants" className="grid min-w-0 gap-3">
      <div className="flex min-w-0 items-center justify-between gap-3">
        {props.participants.length > 0 || invitable ? (
          <button
            aria-haspopup="dialog"
            aria-label={[
              "Participants",
              ...props.participants.map(participantName),
            ].join(", ")}
            className={cn(
              "flex min-w-0 cursor-pointer items-center gap-1.5 rounded-full p-0.5 text-dashboard-text-muted hover:bg-dashboard-fill-strong hover:text-dashboard-text focus-visible:outline-2 focus-visible:outline-ring",
              // The margins put the first circle, inside its 2px stacking
              // ring, on the body edge, and keep the hover fill around it.
              "-my-0.5 -mr-0.5",
              props.participants.length > 0 ? "-ml-1" : "-ml-0.5",
              invitable && "pr-1.5",
            )}
            onClick={() => setOpen(true)}
            ref={triggerRef}
            type="button"
          >
            {/* The button names everyone, so the avatars take no focus and
              show no tooltips here. */}
            <span className="contents" inert>
              <ParticipantAvatarStack
                participants={props.participants}
                size="detail"
              />
            </span>
            {invitable ? <Plus aria-hidden="true" size={14} /> : null}
          </button>
        ) : null}
        {props.trailing}
      </div>
      {open ? (
        <Suspense fallback={null}>
          <ParticipantsDialog
            conversationId={props.conversationId}
            detail={props.detail}
            invitable={invitable}
            onClose={() => {
              setOpen(false);
              // The dialog unmounts, so it cannot return focus itself.
              triggerRef.current?.focus({ preventScroll: true });
            }}
            participants={props.participants}
          />
        </Suspense>
      ) : null}
    </section>
  );
}
