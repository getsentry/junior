import {
  useIsMutating,
  useMutation,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import { useCallback, useReducer } from "react";
import { reorderPinnedThreadsResponseSchema } from "@sentry/junior/api/schema";

import { put } from "../http";
import {
  invalidateThreadFeeds,
  mapThreadFeedCache,
  type ThreadFeedCache,
} from "./threadFeedCache";

const PIN_ORDER_MUTATION_KEY = ["dashboard", "pin-order"];
const feeds = { queryKey: ["dashboard", "conversations"] };

export type PinOrderMove = {
  threadIds: string[];
  onError(): void;
};

export type ReorderPins = (move: PinOrderMove) => void;

export function useReorderPinnedThreads(): ReorderPins {
  const queryClient = useQueryClient();
  const [, renderDrop] = useReducer((count: number) => count + 1, 0);
  const { mutate } = useMutation({
    mutationKey: PIN_ORDER_MUTATION_KEY,
    scope: { id: "pin-order" },
    mutationFn: ({ threadIds }: PinOrderMove) =>
      put(reorderPinnedThreadsResponseSchema, "/api/threads/pin-order", {
        threadIds,
      }),
    onError: (_error, move) => move.onError(),
    onSettled: () =>
      queryClient.isMutating({ mutationKey: PIN_ORDER_MUTATION_KEY }) === 1
        ? invalidateThreadFeeds(queryClient)
        : undefined,
  });
  return useCallback(
    (move: PinOrderMove) => {
      void queryClient.cancelQueries(feeds);
      setPinPositions(queryClient, move.threadIds);
      renderDrop();
      mutate(move);
    },
    [mutate, queryClient],
  );
}

export function usePinOrderSaving(): boolean {
  return useIsMutating({ mutationKey: PIN_ORDER_MUTATION_KEY }) > 0;
}

function setPinPositions(queryClient: QueryClient, threadIds: string[]) {
  const positions = new Map(threadIds.map((id, index) => [id, index]));
  queryClient.setQueriesData<ThreadFeedCache>(feeds, (feed) =>
    feed
      ? mapThreadFeedCache(feed, (conversations) =>
          conversations.map((conversation) => {
            const pinPosition = positions.get(conversation.threadId);
            return pinPosition === undefined
              ? conversation
              : { ...conversation, pinPosition };
          }),
        )
      : feed,
  );
}
