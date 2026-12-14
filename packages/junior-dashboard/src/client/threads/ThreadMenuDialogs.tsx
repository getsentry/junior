import type { SpaceRefReport } from "@sentry/junior/api/schema";

import { MoveToSpaceDialog } from "../spaces/MoveToSpaceDialog";
import { ContinueInSlackDialog } from "./ContinueInSlackDialog";
import { PublishThreadDialog } from "./PublishThreadDialog";

/** A dialog that a conversation menu row opens. */
export type ThreadMenuDialog =
  | "continue-in-slack"
  | "move-to-space"
  | "publish";

/** Show the one dialog that a conversation menu row opened. */
export function ThreadMenuDialogs(props: {
  threadId: string;
  dialog: ThreadMenuDialog | undefined;
  onClose(): void;
  /** The conversation has a Slack thread. */
  slackThread: boolean;
  space: SpaceRefReport | null;
}) {
  const { threadId, onClose } = props;
  switch (props.dialog) {
    case "continue-in-slack":
      return <ContinueInSlackDialog threadId={threadId} onClose={onClose} />;
    case "move-to-space":
      return (
        <MoveToSpaceDialog
          threadId={threadId}
          current={props.space}
          onClose={onClose}
        />
      );
    case "publish":
      return (
        <PublishThreadDialog
          threadId={threadId}
          onClose={onClose}
          slackThread={props.slackThread}
        />
      );
    default:
      return null;
  }
}
