import type { InboxItemPayload } from "@sentry/junior/api/schema";
import { useEffect, useEffectEvent, useRef } from "react";

import type { useLeaveCard, useLeaveRow } from "./rowMotion";

export function useLeaveClosedElsewhere(input: {
  closedElsewhere: readonly InboxItemPayload[];
  expandedKey: string;
  holdLeaving(items: readonly InboxItemPayload[], held: boolean): void;
  holdOpenRow(items: readonly InboxItemPayload[]): void;
  leave: ReturnType<typeof useLeaveRow>;
  leaveCard: ReturnType<typeof useLeaveCard>;
  openItems: readonly InboxItemPayload[];
  releaseHeld(id: string): void;
}) {
  const { closedElsewhere, expandedKey, holdOpenRow, openItems } = input;
  const leaving = useRef(new Set<string>());
  useEffect(() => holdOpenRow(openItems));
  useEffect(() => () => holdOpenRow([]), [holdOpenRow]);
  const closedKey =
    openItems.length > 0 &&
    openItems.every((item) => closedElsewhere.includes(item))
      ? expandedKey
      : undefined;
  const closedCards = closedKey
    ? []
    : openItems
        .filter(
          (item) =>
            closedElsewhere.includes(item) && !leaving.current.has(item.id),
        )
        .map((item) => item.id);
  const leaveClosed = useEffectEvent((key: string) => {
    input.holdLeaving(openItems, true);
    input.leave(key, () => input.holdLeaving(openItems, false));
  });
  const leaveClosedCards = useEffectEvent(() => {
    for (const id of closedCards) {
      leaving.current.add(id);
      input.leaveCard(expandedKey, id, () => {
        input.releaseHeld(id);
        leaving.current.delete(id);
      });
    }
  });
  useEffect(() => {
    if (closedKey) leaveClosed(closedKey);
  }, [closedKey]);
  const closedCardsKey = closedCards.join(" ");
  useEffect(() => {
    if (closedCardsKey) leaveClosedCards();
  }, [closedCardsKey]);
}
