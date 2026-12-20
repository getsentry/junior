import type { InboxItemPayload } from "@sentry/junior/api/schema";
import { inboxItemSchema } from "@sentry/junior/api/schema";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import pLimit from "p-limit";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { useToastManager } from "../components/ui/toast";
import { post } from "../http";
import { fyiCount } from "./inboxModel";
import {
  invalidateInboxItemCollections,
  inboxItemActionsInFlight,
  inboxItemQueryKey,
} from "./queries";

const UNDO_MS = 6_000;
const SWEEP_REQUESTS = 8;

async function commitSweep(
  queryClient: QueryClient,
  items: InboxItemPayload[],
): Promise<string[]> {
  const limit = pLimit(SWEEP_REQUESTS);
  const results = await Promise.allSettled(
    items.map((item) =>
      limit(() =>
        post(
          inboxItemSchema,
          `/api/inbox-items/${encodeURIComponent(item.id)}/actions`,
          { action: "dismiss" },
        ),
      ),
    ),
  );
  const kept: string[] = [];
  for (const [index, result] of results.entries()) {
    const id = items[index]!.id;
    if (result.status === "fulfilled") {
      queryClient.setQueryData(inboxItemQueryKey(id), result.value);
      continue;
    }
    kept.push(id);
    void queryClient.invalidateQueries({
      exact: true,
      queryKey: inboxItemQueryKey(id),
    });
  }
  if (inboxItemActionsInFlight(queryClient) === 0)
    await invalidateInboxItemCollections(queryClient);
  return kept;
}

function unsweep(
  setSwept: (
    update: (current: ReadonlySet<string>) => ReadonlySet<string>,
  ) => void,
  ids: readonly string[],
) {
  setSwept((current) => {
    const next = new Set(current);
    for (const itemId of ids) next.delete(itemId);
    return next;
  });
}

type InboxSweeper = {
  isSwept(id: string): boolean;
  sweep(items: InboxItemPayload[]): void;
};

const InboxSweepContext = createContext<InboxSweeper | null>(null);

type Toasts = Pick<ReturnType<typeof useToastManager>, "add" | "close">;

function ToastsBridge(props: { onToasts: (toasts: Toasts) => void }) {
  const { add, close } = useToastManager();
  const { onToasts } = props;
  useLayoutEffect(() => {
    onToasts({ add, close });
  }, [add, close, onToasts]);
  return null;
}

export function InboxSweepProvider(props: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const toasts = useRef<Toasts | null>(null);
  const onToasts = useCallback((next: Toasts) => {
    toasts.current = next;
  }, []);
  const [swept, setSwept] = useState<ReadonlySet<string>>(() => new Set());
  const pending = useRef(new Map<string, InboxItemPayload[]>());
  const sweeps = useRef(0);

  useEffect(() => {
    const open = pending.current;
    const flush = () => {
      for (const items of open.values()) void commitSweep(queryClient, items);
      open.clear();
    };
    window.addEventListener("pagehide", flush);
    return () => window.removeEventListener("pagehide", flush);
  }, [queryClient]);

  const sweep = useCallback(
    (items: InboxItemPayload[]) => {
      const manager = toasts.current;
      if (items.length === 0 || !manager) return;
      const { add, close } = manager;
      sweeps.current += 1;
      const id = `inbox-sweep-${sweeps.current}`;
      const ids = items.map((item) => item.id);
      setSwept((current) => new Set([...current, ...ids]));
      pending.current.set(id, items);
      const settle = (closing: InboxItemPayload[]) =>
        void commitSweep(queryClient, closing).then((kept) => {
          const failed = closing.filter((item) => kept.includes(item.id));
          if (failed.length === 0) return;
          unsweep(setSwept, kept);
          const errorId = `${id}-error`;
          add({
            actionProps: {
              children: "Retry",
              onClick: () => {
                close(errorId);
                setSwept((current) => new Set([...current, ...kept]));
                settle(failed);
              },
            },
            id: errorId,
            title: `Could not dismiss ${fyiCount(failed.length)}`,
            type: "error",
          });
        });
      const commit = () => {
        if (!pending.current.delete(id)) return;
        settle(items);
      };
      const undo = () => {
        pending.current.delete(id);
        unsweep(setSwept, ids);
        close(id);
      };
      add({
        actionProps: { children: "Undo", onClick: undo },
        description: "Questions and approvals stay.",
        id,
        onClose: commit,
        timeout: UNDO_MS,
        title: `Dismissed ${fyiCount(items.length)}`,
        type: "success",
      });
    },
    [queryClient],
  );
  const sweeper = useMemo<InboxSweeper>(
    () => ({ isSwept: (id) => swept.has(id), sweep }),
    [swept, sweep],
  );

  return (
    <InboxSweepContext.Provider value={sweeper}>
      <ToastsBridge onToasts={onToasts} />
      {props.children}
    </InboxSweepContext.Provider>
  );
}

export function useInboxSweep(): InboxSweeper {
  const sweeper = useContext(InboxSweepContext);
  if (!sweeper) throw new Error("useInboxSweep needs an InboxSweepProvider");
  return sweeper;
}
