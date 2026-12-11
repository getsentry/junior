import { conversationTurnIsActive } from "./turnActivity";
import type { ConversationDetailReport } from "@sentry/junior/api/schema";
import {
  Archive,
  ArchiveRestore,
  ArrowDown,
  ArrowUp,
  Bell,
  FolderInput,
  Globe,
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
import type { Conversation } from "../types";
import type { PinnedRowMove } from "./PinnedConversationOrder";
import { SlackMark } from "./SlackMark";
import { useShareConversationLink } from "./useShareConversationLink";
import { isSpaceRoot } from "../spaces/spaceRoot";

/** One conversation menu row. Each menu renders it with its own primitive. */
export type ConversationMenuItem = ActionSheetItem & {
  /** The label flips to the opposite action after a click. */
  toggle?: boolean;
};

/** What a conversation menu acts on, and what each row does. */
export type ConversationMenu = {
  /** Each toggle gets the state to set. */
  actions: {
    archive(): void;
    continueInSlack(): void;
    delivery(paused: boolean): void;
    /**
     * Set on a Space's root, whose name is its Space's. Edit Space takes
     * the place of Rename and also edits the instructions.
     */
    editSpace?: (() => void) | undefined;
    eventLog(): void;
    /** Set where the menu can confirm leaving a private Conversation. */
    leave?: (() => void) | undefined;
    /** Set where the menu can move the Conversation to a Space. */
    moveToSpace?: (() => void) | undefined;
    /** Set where the menu can confirm making the Conversation public. */
    publish?: (() => void) | undefined;
    pin(pinned: boolean): void;
    rename(): void;
    join(joined: boolean): void;
  };
  /** Unset until the Conversation loads. */
  conversation: Conversation | undefined;
  conversationId: string;
  /** Unset until the detail loads. Rows that need it are greyed out. */
  detail:
    | Pick<
        ConversationDetailReport,
        | "canContinueInSlack"
        | "canPublish"
        | "deliveryPaused"
        | "isParticipant"
        | "leaveEndsAccess"
        | "agentTree"
        | "sentryConversationUrl"
        | "joined"
        | "turnActive"
      >
    | undefined;
  /** The page shows its event log, so the row goes back to the conversation. */
  eventLogOpen?: boolean;
  /** Set on a pinned row that the viewer can reorder. */
  move?: PinnedRowMove | undefined;
  getMarkdown?: (() => Promise<string>) | undefined;
  pending: {
    archive: boolean;
    delivery: boolean;
    pin: boolean;
    join: boolean;
  };
};

/**
 * Whether the dashboard offers Pin and Unpin for a Conversation. A Space is
 * always in the pane, so its root has neither.
 */
export function canPinConversation(
  conversation:
    | Pick<Conversation, "parentConversationId" | "space">
    | undefined,
): boolean {
  return !isSpaceRoot(conversation);
}

/** The API takes pins, renames, and other changes only from participants. */
export function isConversationParticipant(
  menu: Pick<ConversationMenu, "conversation" | "detail">,
): boolean {
  const { conversation, detail } = menu;
  return Boolean(
    conversation && (detail?.isParticipant ?? conversation.isParticipant),
  );
}

/**
 * List the rows of the conversation `⋯` menu and the sidebar row menu, in
 * groups that the menus divide with a separator. Both menus render this
 * list, so their rows, order, labels, icons, and enabled rules stay the same.
 */
export function useConversationMenuItems(
  menu: ConversationMenu,
): ConversationMenuItem[][] {
  const share = useShareConversationLink(menu.conversationId);
  const copy = useCopyText({
    copyingLabel: "Preparing Markdown",
    getText: menu.getMarkdown,
    label: "Copy as Markdown",
  });
  const { actions, conversation, detail, pending } = menu;
  const archived = Boolean(conversation?.archivedAt);
  const pinned = Boolean(conversation?.pinnedAt);
  const participant = isConversationParticipant(menu);
  const live = conversationTurnIsActive(detail, conversation);

  // Most used first: act on the conversation, then its notifications and
  // Slack delivery, then other views of it, then Archive on its own.
  const actItems: ConversationMenuItem[] = [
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
  // A pin restores an archived conversation for everyone, so archived
  // conversations restore first.
  if (!archived && canPinConversation(conversation)) {
    actItems.push({
      // Threads and Tasks use their root's pin.
      disabled:
        !participant ||
        Boolean(conversation?.parentConversationId) ||
        pending.pin,
      icon: pinned ? PinOff : Pin,
      key: "pin",
      label: pinned ? "Unpin" : "Pin",
      onClick: () => actions.pin(!pinned),
      toggle: true,
    });
  }
  // A touch has no drag, so the menu reorders pins too.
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
    ...(actions.editSpace
      ? { key: "edit-space", label: "Edit Space", onClick: actions.editSpace }
      : { key: "rename", label: "Rename", onClick: actions.rename }),
  });
  // A root with no Space or a Space root's child moves, as in the API. A
  // deeper child is in the Space of its root, and a Space's root never moves.
  // Only a public Conversation can join a Space, so private work never moves.
  if (
    actions.moveToSpace &&
    (conversation?.kind === "thread" || conversation?.kind === "automation") &&
    (conversation.parentConversationId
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
    });
  }
  if (actions.publish && detail?.canPublish) {
    actItems.push({
      icon: Globe,
      key: "publish",
      label: "Make public",
      onClick: actions.publish,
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

  const notifyItems: ConversationMenuItem[] = [];
  // Which rows show comes from the row, so a menu opens with every row and
  // none moves when the detail loads. A row that waits for the detail shows
  // greyed out until then. The detail is fresher once it loads.
  const flags = detail ?? conversation;
  // Leave takes it out of your feed, and Join puts it back. A private
  // Participant always gets Leave, which ends access, so only a menu with
  // its dialog offers it. A reader who is not a Participant of a private
  // root gets no Join. A child follows its root's.
  const joinedState = detail?.joined ?? conversation?.joined;
  const joined = joinedState === true;
  const leaveEndsAccess = flags?.leaveEndsAccess === true;
  const showsLeave = joined || leaveEndsAccess;
  if (
    !conversation?.parentConversationId &&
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
      // The API refuses while a Turn runs.
      disabled: Boolean(live),
      icon: SlackIcon,
      key: "continue-in-slack",
      label: "Continue in Slack",
      onClick: actions.continueInSlack,
    });
  }
  // Only a viewer who can detach the conversation gets `deliveryPaused`.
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

  const viewItems: ConversationMenuItem[] = [
    {
      icon: menu.eventLogOpen ? MessagesSquare : ScrollText,
      key: "event-log",
      label: menu.eventLogOpen ? "Back to conversation" : "Open event log",
      onClick: actions.eventLog,
    },
    {
      // Greyed out until the detail gives the link, and where Sentry is
      // not set up.
      disabled: !detail?.sentryConversationUrl,
      href: detail?.sentryConversationUrl,
      icon: SentryGlyph,
      key: "sentry",
      label: "Open in Sentry",
    },
  ];

  const archiveItem: ConversationMenuItem = {
    disabled: !participant || pending.archive,
    icon: archived ? ArchiveRestore : Archive,
    key: "archive",
    label: pending.archive
      ? "Saving archive state"
      : archived
        ? "Restore"
        : "Archive",
    onClick: actions.archive,
  };
  // An empty group, such as notify on a child, would draw two separators.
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

/** Draw the Sentry glyph in the current text color. */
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
