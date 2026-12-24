import * as z from "zod";
import type { ThreadsContext } from "@/threads/context";

const RECENT_EVENT_LIMIT = 20;

const reasoningPartSchema = z.object({
  type: z.literal("thinking"),
  thinking: z.string().trim().min(1),
  redacted: z.literal(false).optional(),
});

const assistantMessageSchema = z.object({
  type: z.literal("assistant_message"),
  content: z.array(z.unknown()),
});

export interface TurnReasoning {
  seq: number;
  text: string;
}

export async function readTurnReasoning(
  app: Pick<ThreadsContext, "stores">,
  threadId: string,
): Promise<TurnReasoning | undefined> {
  const { events } = await app.stores.events.query(threadId, {
    limit: RECENT_EVENT_LIMIT,
    types: ["assistant_message", "message", "turn_started"],
  });
  for (const { data, seq } of [...events].reverse()) {
    const message = assistantMessageSchema.safeParse(data);
    if (!message.success) return undefined;
    const reasoning = message.data.content
      .flatMap((part) => reasoningPartSchema.safeParse(part).data ?? [])
      .at(-1);
    if (reasoning) return { seq, text: reasoning.thinking };
  }
  return undefined;
}
