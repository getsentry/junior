import * as z from "zod";

const stoppedThreadMessageSchema = z
  .object({
    inboundMessageId: z.string().min(1),
    text: z.string().min(1),
  })
  .strict();

export const stopThreadTurnResponseSchema = z
  .object({
    threadId: z.string().min(1),
    status: z
      .enum(["no_work", "requested"])
      .describe(
        "`requested` when the running turn was asked to stop. `no_work` when no turn was running. Child agents are stopped in both cases.",
      ),
    stoppedInboundMessageIds: z
      .array(z.string().min(1))
      .describe("Messages that waited for the turn and were dropped."),
    stoppedMessages: z
      .array(stoppedThreadMessageSchema)
      .describe("Your own dropped messages, with their text."),
  })
  .strict();

export type StopThreadTurnResponse = z.infer<
  typeof stopThreadTurnResponseSchema
>;
