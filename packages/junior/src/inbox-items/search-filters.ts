import type { InboxItemOwnerKind } from "@/db/schema/inbox-items";
import type { InboxItemStatus } from "@/inbox-items/store";

export interface InboxItemPosition {
  createdAt: Date;
  id: string;
}

export interface InboxItemWaitingPosition extends InboxItemPosition {
  needsUser: boolean;
}

export interface InboxItemClosedPosition {
  closedAt: Date;
  id: string;
}

export interface InboxItemFilters {
  after?: InboxItemPosition;
  afterWaiting?: InboxItemWaitingPosition;
  assignee?: { everyone: true } | { userId: string };
  automationId?: string;
  closedBefore?: InboxItemClosedPosition;
  threadId?: string;
  forUserId?: string;
  ownerKind?: InboxItemOwnerKind;
  awakeForUserId?: string;
  snoozedForUserId?: string;
  limit: number;
  query?: string;
  order?: "closed" | "oldest" | { needsUserId: string };
  statuses: readonly InboxItemStatus[];
  subjectId?: string;
}
