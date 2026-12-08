import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";

import { prefetchConversationDetail } from "./conversationPrefetch";
import {
  conversationDetailQueryKey,
  conversationDetailQueryOptions,
} from "./queries";

/**
 * Own the open state of a row's menus. Some rows come from the detail, so a
 * menu opens only once the detail is in the cache: rows that show after the
 * menu would move the row under the pointer. `menuRoot(key)` gives the props
 * of one menu root; only one menu of the row is open at a time.
 */
export function useRowMenuOpen(conversationId: string) {
  const queryClient = useQueryClient();
  const [openMenu, setOpenMenu] = useState<string>();
  // Each open or close starts a new request, so a late read opens nothing.
  const request = useRef(0);

  const open = async (key: string) => {
    const id = ++request.current;
    const detailKey = conversationDetailQueryKey(conversationId);
    if (queryClient.getQueryData(detailKey) === undefined) {
      await prefetchConversationDetail(queryClient, conversationId);
    }
    // An open Conversation fetches its own detail, which the prefetch skips.
    if (queryClient.getQueryData(detailKey) === undefined) {
      await queryClient
        .ensureQueryData(conversationDetailQueryOptions(conversationId))
        // The menu then shows the rows that need no detail.
        .catch(() => undefined);
    }
    if (request.current === id) setOpenMenu(key);
  };

  return (key: string) => ({
    open: openMenu === key,
    onOpenChange: (next: boolean) => {
      if (next) {
        void open(key);
        return;
      }
      request.current++;
      setOpenMenu(undefined);
    },
  });
}
