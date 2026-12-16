import { MessagesSquare, Zap } from "lucide-react";
import { Link } from "react-router";
import type { InboxItemPayload } from "@sentry/junior/api/schema";

import { buttonVariants } from "../components/ui/button";
import { threadPath } from "../threads/threadRoutes";
import { cn } from "../styles";
import { itemThreadId } from "./inboxItemFormat";
import { useInboxItemTurnMessage } from "./InboxItemTurnMessage";
import { LOOK_CLASSES, type ButtonLook } from "./RowDismissButton";
import { onLinkOpen } from "./rowClick";

export type RowOpenTarget = {
  automation: boolean;
  label: string;
  onClick?(): void;
  path: string;
};

export function RowOwnerLink(props: {
  look?: ButtonLook | undefined;
  main?: boolean;
  open: RowOpenTarget;
  path?: string | undefined;
}) {
  const OwnerIcon = props.open.automation ? Zap : MessagesSquare;
  return (
    <Link
      aria-label={props.open.label}
      className={cn(
        buttonVariants({ variant: props.main ? "default" : "ghost" }),
        props.look && LOOK_CLASSES[props.look],
      )}
      {...onLinkOpen(props.open.onClick)}
      to={props.path ?? props.open.path}
    >
      <OwnerIcon aria-hidden="true" size={15} />
      {props.open.automation ? "Automation" : "Thread"}
    </Link>
  );
}

export function ReplyNoticeLink(props: {
  item: InboxItemPayload;
  open: RowOpenTarget;
}) {
  const reply = useInboxItemTurnMessage(props.item);
  const threadId = itemThreadId(props.item);
  return (
    <RowOwnerLink
      look="tall"
      main
      open={props.open}
      path={
        reply && threadId
          ? threadPath(threadId, { messageId: reply.messageId })
          : undefined
      }
    />
  );
}
