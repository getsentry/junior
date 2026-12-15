import type { AgentMessage } from "@earendil-works/pi-agent-core";
import * as z from "zod";

export const piMessageSchema = z
  .object({
    role: z.string(),
  })
  .passthrough()
  // boundary cast needs no `@ts-expect-error` when Pi changes its types.
  .transform((value): AgentMessage => value as typeof value & AgentMessage);

export type PiMessage = z.output<typeof piMessageSchema>;
