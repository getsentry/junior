import type { SpaceRefReport } from "@sentry/junior/api/schema";

import { MoveToSpaceDialog } from "../spaces/MoveToSpaceDialog";
import { ContinueInSlackDialog } from "./ContinueInSlackDialog";
import { PublishConversationDialog } from "./PublishConversationDialog";

/** A dialog that a conversation menu row opens. */
export type ConversationMenuDialog =
  | "continue-in-slack"
  | "move-to-space"
  | "publish";

/** Show the one dialog that a conversation menu row opened. */
export function ConversationMenuDialogs(props: {
  conversationId: string;
  dialog: ConversationMenuDialog | undefined;
  onClose(): void;
  /** The conversation has a Slack thread. */
  slackThread: boolean;
  space: SpaceRefReport | null;
}) {
  const { conversationId, onClose } = props;
  switch (props.dialog) {
    case "continue-in-slack":
      return (
        <ContinueInSlackDialog
          conversationId={conversationId}
          onClose={onClose}
        />
      );
    case "move-to-space":
      return (
        <MoveToSpaceDialog
          conversationId={conversationId}
          current={props.space}
          onClose={onClose}
        />
      );
    case "publish":
      return (
        <PublishConversationDialog
          conversationId={conversationId}
          onClose={onClose}
          slackThread={props.slackThread}
        />
      );
    default:
      return null;
  }
}
