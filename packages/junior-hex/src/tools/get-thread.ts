import {
  definePluginTool,
  PluginToolInputError,
} from "@sentry/junior-plugin-api";
import * as z from "zod";
import { readThread, threadLink } from "../hex-thread.js";

const getThreadOutputSchema = z.object({
  status: z
    .enum(["complete", "running", "error"])
    .describe(
      "`complete`: Hex's agent finished. `running`: it is still working; read again later. `error`: the thread failed, or Hex sent a reply this tool cannot read.",
    ),
  thread_id: z.string(),
  url: z.string().optional(),
  raw: z
    .string()
    .describe(
      "The thread's messages, oldest first. For a reply this tool cannot read, Hex's text.",
    ),
});

/** The thread ID in a Hex thread link, or the input when it is not a link. */
function threadId(thread: string): string {
  if (!URL.canParse(thread)) return thread;
  const link = threadLink(thread);
  if (!link) {
    throw new PluginToolInputError(
      `${thread} is not a Hex thread link. Pass a link that ends in /thread/<id>, or the thread ID.`,
      { reason: "invalid_thread" },
    );
  }
  return link.id;
}

/** Read an existing Hex thread without asking its agent anything. */
export const hexGetThreadTool = definePluginTool({
  annotations: {
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
    readOnlyHint: true,
  },
  description:
    "Read the messages and status of an existing Hex thread, such as one that someone shares. Does not ask Hex's agent anything.",
  // Hex threads are readable only by members of the Hex workspace.
  guardian: async (input) => ({
    target: `Hex thread ${input.thread}`,
    audience: "internal",
  }),
  inputSchema: z
    .object({
      thread: z
        .string()
        .min(1)
        .describe("Hex thread link, or the thread ID at the end of one."),
    })
    .strict(),
  outputSchema: getThreadOutputSchema,
  async execute(input, _options, ctx) {
    // Every Turn has an MCP manager, and the manifest declares wrapped tools.
    return await readThread(ctx.mcp!, threadId(input.thread));
  },
});
