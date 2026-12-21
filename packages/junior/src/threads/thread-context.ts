import type { AppContext } from "@/app/context-types";

const CURSOR_TURN_LOOKBACK = 10;

export async function loadThreadContextCursor(
  app: Pick<AppContext, "stores">,
  args: {
    threadId: string;
    turnId: string;
  },
): Promise<number | undefined> {
  const store = app.stores.events;
  const [started, completed] = await Promise.all([
    store.query(args.threadId, {
      limit: CURSOR_TURN_LOOKBACK,
      types: ["turn_started"],
    }),
    store.query(args.threadId, {
      limit: CURSOR_TURN_LOOKBACK,
      types: ["turn_completed"],
    }),
  ]);
  const finished = new Set(
    completed.events.flatMap((event) =>
      event.data.type === "turn_completed" && event.data.outcome !== "cancelled"
        ? [event.data.turnId]
        : [],
    ),
  );
  const previous = [...started.events]
    .reverse()
    .find(
      (event) =>
        event.data.type === "turn_started" &&
        event.data.turnId !== args.turnId &&
        finished.has(event.data.turnId),
    );
  return previous?.data.type === "turn_started"
    ? previous.data.threadContextThroughSeq
    : undefined;
}

export async function loadThreadContextTrimFloor(
  app: Pick<AppContext, "stores">,
  args: { threadId: string; turnId: string },
): Promise<number | undefined> {
  const page = await app.stores.events.query(args.threadId, {
    limit: CURSOR_TURN_LOOKBACK + 1,
    types: ["turn_started"],
  });
  const cursors = page.events
    .filter(
      (event) =>
        event.data.type === "turn_started" && event.data.turnId !== args.turnId,
    )
    .slice(-CURSOR_TURN_LOOKBACK)
    .flatMap((event) =>
      event.data.type === "turn_started" &&
      event.data.threadContextThroughSeq !== undefined
        ? [event.data.threadContextThroughSeq]
        : [],
    );
  return cursors.length > 0 ? Math.min(...cursors) : undefined;
}
