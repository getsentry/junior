import type { AppContext } from "@/app/context-types";
import {
  ADD_REACTION_DESCRIPTION,
  REACTIONS_TOOL_SOURCE,
  addReaction,
  addReactionInputSchema,
  addReactionResultSchema,
  type ReactionTarget,
} from "@/chat/tool-support/add-reaction";
import type { ToolState } from "@/chat/tool-support/types";
import { zodTool } from "@/chat/tool-support/zod-tool";

/** @runBuilt addReaction */
export function createAddReactionTool(
  app: Pick<AppContext, "stores">,
  state: ToolState,
  target: ReactionTarget | undefined,
) {
  return zodTool({
    exposure: "deferred",
    source: REACTIONS_TOOL_SOURCE,
    approvalMode: "approve",
    annotations: {
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
      readOnlyHint: false,
    },
    description: ADD_REACTION_DESCRIPTION,
    inputSchema: addReactionInputSchema,
    outputSchema: addReactionResultSchema,
    execute: (input, options) =>
      addReaction(app, input, options, state, { target }),
  });
}
