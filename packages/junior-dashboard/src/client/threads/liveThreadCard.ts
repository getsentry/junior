import {
  threadCardStatus,
  type OwnedObjectAnnotation,
} from "@sentry/junior/api/schema";

import type { Thread } from "../types";

export function isThreadCard(
  card: Pick<OwnedObjectAnnotation, "objectType" | "plugin">,
): boolean {
  return card.plugin === "junior" && card.objectType === "conversation";
}

export function liveThreadCard(
  card: OwnedObjectAnnotation,
  threads: ReadonlyMap<string, Thread>,
): OwnedObjectAnnotation {
  const thread = isThreadCard(card) ? threads.get(card.key) : undefined;
  if (!thread) return card;
  return {
    ...card,
    label: thread.displayTitle,
    title: thread.displayTitle,
    status: threadCardStatus({
      archivedAt: thread.archivedAt,
      status: thread.treeState ?? thread.status,
    }),
  };
}
