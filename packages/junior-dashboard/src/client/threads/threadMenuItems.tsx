import { threadTurnIsActive } from "./turnActivity";
import type { ThreadDetailReport } from "@sentry/junior/api/schema";
import {
  Archive,
  ArchiveRestore,
  ArrowDown,
  ArrowUp,
  Bell,
  FolderInput,
  LogOut,
  MessageSquareShare,
  MessagesSquare,
  Pencil,
  Pin,
  PinOff,
  ScrollText,
  Unlink,
} from "lucide-react";

import type { ActionSheetItem } from "../components/BottomSheet";
import { useCopyText } from "../components/CopyButton";
import type { Thread } from "../types";
import type { PinnedRowMove } from "./PinnedThreadOrder";
import { SlackMark } from "./SlackMark";
import { useShareThreadLink } from "./useShareThreadLink";
import { isSpaceRoot } from "../spaces/spaceRoot";

export type ThreadMenuItem = ActionSheetItem & {
  shortcut?: string;
  toggle?: boolean;
};

export type ThreadMenu = {
  actions: {
    archive(): void;
    continueInSlack(): void;
    delivery(paused: boolean): void;
    editSpace?: (() => void) | undefined;
    eventLog(): void;
    leave?: (() => void) | undefined;
    moveToSpace?: (() => void) | undefined;
    pin(pinned: boolean): void;
    rename(): void;
    join(joined: boolean): void;
  };
  conversation: Thread | undefined;
  threadId: string;
  detail:
    | Pick<
        ThreadDetailReport,
        | "canContinueInSlack"
        | "deliveryPaused"
        | "isParticipant"
        | "leaveEndsAccess"
        | "agentTree"
        | "sentryConversationUrl"
        | "joined"
        | "turnActive"
      >
    | undefined;
  eventLogOpen?: boolean;
  move?: PinnedRowMove | undefined;
  getMarkdown?: (() => Promise<string>) | undefined;
  pending: {
    archive: boolean;
    delivery: boolean;
    pin: boolean;
    join: boolean;
  };
};

export function canPinThread(
  conversation: Pick<Thread, "parentThreadId" | "space"> | undefined,
): boolean {
  return !isSpaceRoot(conversation);
}

export function isThreadParticipant(
  menu: Pick<ThreadMenu, "conversation" | "detail">,
): boolean {
  const { conversation, detail } = menu;
  return Boolean(
    conversation && (detail?.isParticipant ?? conversation.isParticipant),
  );
}

export function useThreadMenuItems(menu: ThreadMenu): ThreadMenuItem[][] {
  const share = useShareThreadLink(menu.threadId);
  const copy = useCopyText({
    copyingLabel: "Preparing Markdown",
    getText: menu.getMarkdown,
    label: "Copy as Markdown",
  });
  const { actions, conversation, detail, pending } = menu;
  const archived = Boolean(conversation?.archivedAt);
  const pinned = Boolean(conversation?.pinnedAt);
  const participant = isThreadParticipant(menu);
  const live = threadTurnIsActive(detail, conversation);

  const actItems: ThreadMenuItem[] = [
    {
      disabled: share.disabled,
      feedback: share.feedback,
      icon: share.icon,
      key: "share",
      label: share.label,
      onClick: () => void share.share(),
      stayOpen: true,
    },
  ];
  if (!archived && canPinThread(conversation)) {
    actItems.push({
      disabled:
        !participant || Boolean(conversation?.parentThreadId) || pending.pin,
      icon: pinned ? PinOff : Pin,
      key: "pin",
      label: pinned ? "Unpin" : "Pin",
      onClick: () => actions.pin(!pinned),
      shortcut: "p",
      toggle: true,
    });
  }
  if (menu.move) {
    actItems.push(
      {
        disabled: !menu.move.up,
        icon: ArrowUp,
        key: "move-up",
        label: "Move up",
        onClick: menu.move.up,
      },
      {
        disabled: !menu.move.down,
        icon: ArrowDown,
        key: "move-down",
        label: "Move down",
        onClick: menu.move.down,
      },
    );
  }
  actItems.push({
    disabled: !participant,
    icon: Pencil,
    shortcut: "r",
    ...(actions.editSpace
      ? { key: "edit-space", label: "Edit Space", onClick: actions.editSpace }
      : { key: "rename", label: "Rename", onClick: actions.rename }),
  });
  if (
    actions.moveToSpace &&
    (conversation?.kind === "thread" || conversation?.kind === "automation") &&
    (conversation.parentThreadId
      ? Boolean(conversation.space) && detail?.agentTree?.length === 2
      : !conversation.space) &&
    conversation.visibility === "public"
  ) {
    actItems.push({
      disabled: !participant,
      icon: FolderInput,
      key: "move-to-space",
      label: "Move to Space",
      onClick: actions.moveToSpace,
      shortcut: "m",
    });
  }
  actItems.push({
    disabled: copy.disabled,
    icon: copy.icon,
    key: "copy-markdown",
    label: copy.label,
    onClick: () => void copy.copy(),
    stayOpen: true,
  });

  const notifyItems: ThreadMenuItem[] = [];
  const flags = detail ?? conversation;
  const joinedState = detail?.joined ?? conversation?.joined;
  const joined = joinedState === true;
  const leaveEndsAccess = flags?.leaveEndsAccess === true;
  const showsLeave = joined || leaveEndsAccess;
  if (
    !conversation?.parentThreadId &&
    (!leaveEndsAccess || actions.leave) &&
    (!conversation ||
      leaveEndsAccess ||
      conversation.isParticipant ||
      conversation.visibility === "public")
  ) {
    notifyItems.push({
      disabled: joinedState === undefined || pending.join,
      icon: showsLeave ? LogOut : Bell,
      key: "join-leave",
      label: showsLeave ? "Leave" : "Join",
      onClick:
        leaveEndsAccess && actions.leave
          ? actions.leave
          : () => actions.join(!joined),
      toggle: !leaveEndsAccess,
    });
  }
  if (flags?.canContinueInSlack) {
    notifyItems.push({
      disabled: Boolean(live),
      icon: SlackIcon,
      key: "continue-in-slack",
      label: "Continue in Slack",
      onClick: actions.continueInSlack,
    });
  }
  const deliveryPaused = flags?.deliveryPaused;
  if (deliveryPaused !== undefined) {
    notifyItems.push({
      disabled: pending.delivery,
      icon: deliveryPaused ? MessageSquareShare : Unlink,
      key: "delivery",
      label: deliveryPaused ? "Reattach to Slack" : "Detach from Slack",
      onClick: () => actions.delivery(!deliveryPaused),
      toggle: true,
    });
  }

  const viewItems: ThreadMenuItem[] = [
    {
      icon: menu.eventLogOpen ? MessagesSquare : ScrollText,
      key: "event-log",
      label: menu.eventLogOpen ? "Back to thread" : "Open event log",
      onClick: actions.eventLog,
    },
    {
      disabled: !detail?.sentryConversationUrl,
      href: detail?.sentryConversationUrl,
      icon: SentryGlyph,
      key: "sentry",
      label: "Open in Sentry",
    },
  ];

  const archiveItem: ThreadMenuItem = {
    disabled: !participant || pending.archive,
    icon: archived ? ArchiveRestore : Archive,
    key: "archive",
    label: pending.archive
      ? "Saving archive state"
      : archived
        ? "Restore"
        : "Archive",
    onClick: actions.archive,
    shortcut: "a",
  };
  return [actItems, notifyItems, viewItems, [archiveItem]].filter(
    (items) => items.length > 0,
  );
}

function SlackIcon(props: { className?: string }) {
  return (
    <span aria-hidden="true" className="inline-flex">
      <SlackMark className={props.className} />
    </span>
  );
}

function SentryGlyph(props: { className?: string }) {
  return (
    <svg
      aria-hidden="true"
      className={props.className}
      fill="currentColor"
      viewBox="0 0 24 24"
    >
      <path d="M13.91 2.505c-.873-1.448-2.972-1.448-3.844 0L6.904 7.92a15.478 15.478 0 0 1 8.53 12.811h-2.221A13.301 13.301 0 0 0 5.784 9.814l-2.926 5.06a7.65 7.65 0 0 1 4.435 5.848H2.194a.365.365 0 0 1-.298-.534l1.413-2.402a5.16 5.16 0 0 0-1.614-.913L.296 19.275a2.182 2.182 0 0 0 .812 2.999 2.24 2.24 0 0 0 1.086.288h6.983a9.322 9.322 0 0 0-3.845-8.318l1.11-1.922a11.47 11.47 0 0 1 4.95 10.24h5.915a17.242 17.242 0 0 0-7.885-15.28l2.244-3.845a.37.37 0 0 1 .504-.13c.255.14 9.75 16.708 9.928 16.9a.365.365 0 0 1-.327.543h-2.287c.029.612.029 1.223 0 1.831h2.297a2.206 2.206 0 0 0 1.922-3.31z" />
    </svg>
  );
}
