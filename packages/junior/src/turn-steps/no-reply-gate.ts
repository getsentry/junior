import type { ToolCall } from "@earendil-works/pi-ai";
import { NO_REPLY_TOOL_NAME } from "@/chat/no-reply";
import { listObjectsCreatedInTurn } from "@/chat/plugins/annotations";
import type { EngineContext } from "@/core/engine-context";
import { loadTurnAgentHistory } from "@/core/history/read";
import type { ToolResult } from "@/core/tool";

export async function refuseNoReplyAfterCreate(
  ctx: Pick<EngineContext, "executor">,
  turnId: string,
  calls: readonly ToolCall[],
): Promise<Map<string, ToolResult>> {
  const call = calls.find(({ name }) => name === NO_REPLY_TOOL_NAME);
  if (!call) return new Map();
  const history = await loadTurnAgentHistory(ctx, turnId);
  const firstReply = history.find((message) => message.role === "assistant");
  const refusedBefore = history.some(
    (message) =>
      message.role === "toolResult" &&
      typeof message.details === "object" &&
      message.details !== null &&
      "noReplyRefused" in message.details,
  );
  if (!firstReply || refusedBefore) return new Map();
  const created = await listObjectsCreatedInTurn(ctx.executor.db(), {
    turnId,
    since: new Date(firstReply.timestamp),
  });
  if (created.length === 0) return new Map();
  const names = created
    .map(({ title, url }) => (url ? `[${title ?? url}](${url})` : title))
    .filter(Boolean)
    .join(", ");
  return new Map([
    [
      call.id,
      {
        content: [
          {
            type: "text",
            text: `This Turn created ${names}. End it with a reply that says so, not \`${NO_REPLY_TOOL_NAME}\`: a quiet end drops its card, and nobody learns about it.`,
          },
        ],
        details: { noReplyRefused: "created_objects" },
        isError: true,
      },
    ],
  ]);
}
