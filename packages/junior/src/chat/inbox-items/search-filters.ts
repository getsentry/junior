/** Positions and filters of an Inbox item search. */
import type { InboxItemOwnerKind } from "@/db/schema/inbox-items";
import type { InboxItemStatus } from "./store";

/**
 * A position in the oldest-first order: the last item of a page. Search
 * returns the items after it.
 */
export interface InboxItemPosition {
  createdAt: Date;
  id: string;
}

/**
 * A position in the waiting-first order: the last item of a page, and
 * whether it needs the User. Search returns the items after it.
 */
export interface InboxItemWaitingPosition extends InboxItemPosition {
  needsUser: boolean;
}

/**
 * A position in the newest-closed-first order: the last closed item of a
 * page. Search returns the items closed before it.
 */
export interface InboxItemClosedPosition {
  closedAt: Date;
  id: string;
}

/** Filters for Inbox item search. Every filter is optional. */
export interface InboxItemFilters {
  /**
   * Return only the items after this position. Use it with `order: "oldest"`
   * and one status group, such as only open items, because open items sort
   * first.
   */
  after?: InboxItemPosition;
  /**
   * Return only the items after this position. Use it with
   * `order: { needsUserId }` and only open items.
   */
  afterWaiting?: InboxItemWaitingPosition;
  /** One assigned User, or Everyone. */
  assignee?: { everyone: true } | { userId: string };
  automationId?: string;
  /**
   * Return only the items closed before this position. Use it with
   * `order: "closed"` and closed statuses.
   */
  closedBefore?: InboxItemClosedPosition;
  conversationId?: string;
  /**
   * Drop the items that are assigned only to other people
   * (`inboxItemForUser`).
   */
  forUserId?: string;
  /** Keep only the items that need this User (`inboxItemNeedsUser`). */
  needsUserId?: string;
  /** Keep only the items that this kind of owner owns. */
  ownerKind?: InboxItemOwnerKind;
  /** Drop the items in Inbox rows that this User snoozed. */
  awakeForUserId?: string;
  /** Keep only the items in Inbox rows that this User snoozed. */
  snoozedForUserId?: string;
  limit: number;
  /** Words to find in the title or body. */
  query?: string;
  /**
   * `oldest` sorts by creation, oldest first. `closed` sorts closed items by
   * when they closed, newest first. `{ needsUserId }` puts the items that
   * need that User first (`inboxItemNeedsUser`), then the rest, each group
   * newest created first. By default the newest change comes first.
   */
  order?: "closed" | "oldest" | { needsUserId: string };
  statuses: readonly InboxItemStatus[];
  subjectId?: string;
}
