import * as z from "zod";
import { AGENT_UPDATE_EVENT_TYPE } from "@/chat/events/agent-event-type";
import type { EngineContext } from "@/core/engine-context";
import { findInputsReadBefore } from "@/core/turn/inbox";
import { turnInputPayloadSchema } from "@/turn-records/input-payload";
import { inputSource } from "@/turn-records/input-source";

export const inboundMessageSenderSchema = z
  .object({
    threadId: z.string().min(1),
    turnId: z.string().min(1),
  })
  .strict();

export type InboundMessageSender = z.output<typeof inboundMessageSenderSchema>;

export function readInboundMessageSender(message: {
  input: { metadata?: Record<string, unknown> | undefined };
}): InboundMessageSender | undefined {
  const parsed = inboundMessageSenderSchema.safeParse(
    message.input.metadata?.["sender"],
  );
  return parsed.success ? parsed.data : undefined;
}

const turnIdSchema = z.uuid();

export async function turnAgentUpdateSenders(
  { executor }: Pick<EngineContext, "executor">,
  { turnId, seq }: { turnId: string; seq: number },
): Promise<InboundMessageSender[]> {
  if (!turnIdSchema.safeParse(turnId).success) return [];
  const inputs = await findInputsReadBefore({ executor }, { turnId, seq });
  return inputs.flatMap(({ payload, source }) => {
    const update = turnInputPayloadSchema.parse(payload).agentUpdate;
    const parsed = inputSource(source);
    return update &&
      parsed.kind === "event" &&
      parsed.eventType === AGENT_UPDATE_EVENT_TYPE
      ? [{ threadId: update.senderThreadId, turnId: update.senderTurnId }]
      : [];
  });
}
