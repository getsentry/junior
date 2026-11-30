import * as z from "zod";
import {
  findOwnedWatch,
  listOwnedWatches,
  stopOwnedWatch,
} from "@/chat/events/owned-watches";
import { RESOURCE_WATCH_TOOL_SOURCE } from "@/chat/events/tool-support";
import { juniorToolOutputSchema } from "@/chat/tool-support/structured-result";
import { zodTool, zodToolDefinition } from "@/chat/tool-support/zod-tool";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import type { ToolRuntimeContext } from "@/chat/tool-support/types";

const resultDataSchema = z
  .object({
    watching_status: z.literal("stopped"),
    stopped_ids: z.array(z.string().min(1)),
  })
  .strict();

const outputSchema = juniorToolOutputSchema.merge(resultDataSchema);

export const stopWatchingResourcesToolDefinition = zodToolDefinition({
  annotations: {
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: false,
    readOnlyHint: false,
  },
  description:
    "Stop one watch by id. When a person asked for the stop, confirm it in a short reply after this call. Infer terse stop requests from context, and inspect active watches when the target is unclear. The watch can belong to the current conversation or to a child agent below it.",
  exposure: "deferred",
  source: RESOURCE_WATCH_TOOL_SOURCE,
  inputSchema: z
    .object({
      id: z
        .string()
        .min(1)
        .nullable()
        .optional()
        .describe(
          "Watch id. Omit it, or pass null, only when the person explicitly asks to stop every watch in this conversation; that also stops every watch of its child agents.",
        ),
    })
    .strict(),
  outputSchema,
});

/**
 * Create the tool that stops watches this conversation owns. The conversation
 * owns its own watches and those of every child agent below it, so a stop of
 * every watch also stops the watches of those child agents. A child agent
 * cannot stop a watch of its parent or of a sibling.
 */
export function createStopWatchingResourcesTool(context: ToolRuntimeContext) {
  return zodTool({
    ...stopWatchingResourcesToolDefinition,
    async execute({ id }) {
      let stoppedIds: string[];
      if (id) {
        const owned = await findOwnedWatch(context.app, {
          conversationId: context.conversationId,
          id,
        });
        const stopped = owned
          ? await stopOwnedWatch(context.app, {
              conversationId: context.conversationId,
              watch: owned,
            })
          : undefined;
        if (!stopped) {
          throw new ToolInputError(
            "Watch was not found in the current conversation or its child agents. Use listWatches to find its id.",
          );
        }
        if (stopped.status === "completed") {
          throw new ToolInputError(
            "Watch already completed; delivered input cannot be recalled.",
          );
        }
        stoppedIds = [stopped.id];
      } else {
        stoppedIds = [];
        for (const { watch } of await listOwnedWatches(
          context.app,
          context.conversationId,
        )) {
          // oxlint-disable-next-line no-await-in-loop -- Each stop takes the shared timer index lock, so stop one watch at a time.
          const stopped = await stopOwnedWatch(context.app, {
            conversationId: context.conversationId,
            watch,
          });
          if (stopped?.status === "cancelled") {
            stoppedIds.push(stopped.id);
          }
        }
      }
      const details = {
        watching_status: "stopped" as const,
        stopped_ids: stoppedIds,
      };
      return {
        ...details,
      };
    },
  });
}
