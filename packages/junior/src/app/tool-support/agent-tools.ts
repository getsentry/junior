import type { AppContext } from "@/app/context-types";
import { REPORT_BLOCKED_TOOL_NAME } from "@/chat/blocked-report";
import { NO_REPLY_TOOL_NAME } from "@/chat/no-reply";
import {
  createSlackThreadSearchChannelPort,
  slackThreadSearchChannelFilter,
} from "@/chat/slack/tool-support/thread-search";
import {
  forTurnsThat,
  runBuiltTool,
  staticTool,
  toolTable,
  type StaticToolRules,
  type ToolRun,
} from "@/chat/tool-tables/table";
import {
  archiveAgentToolDefinition,
  createArchiveAgentTool,
} from "@/chat/tools/runtime/archive-agent";
import {
  createListAgentsTool,
  listAgentsToolDefinition,
} from "@/chat/tools/runtime/list-agents";
import {
  createMessageAgentTool,
  messageAgentToolDefinition,
} from "@/chat/tools/runtime/message-agent";
import {
  createNoReplyTool,
  noReplyToolDefinition,
} from "@/chat/tools/runtime/no-reply";
import {
  createReplyTool,
  replyToolDefinition,
} from "@/chat/tools/runtime/reply";
import {
  createReportBlockedTool,
  reportBlockedToolDefinition,
} from "@/chat/tools/runtime/report-blocked";
import {
  createStartAgentTool,
  startAgentToolDefinition,
} from "@/chat/tools/runtime/start-agent";
import {
  createStopAgentTool,
  stopAgentToolDefinition,
} from "@/chat/tools/runtime/stop-agent";
import { createCallMcpToolTool } from "@/chat/tools/skill/call-mcp-tool";
import { createSearchMcpToolsTool } from "@/chat/tools/skill/search-mcp-tools";
import { REPLY_TOOL_NAME } from "@/chat/turn-answer";
import { createThreadSearchEmbedder } from "@/threads/embedding";

const CHILD_AGENTS = {
  when: ({ listedTools: { agents } }) =>
    agents === "children" || agents === "children_and_parent",
} satisfies StaticToolRules;

function configuredMcpToolManager({ context }: ToolRun) {
  const manager = context.mcpToolManager;
  return manager && manager.getAvailableProviderCatalog().length > 0
    ? manager
    : undefined;
}

export const agentTools = toolTable<AppContext>({
  startAgent: staticTool(
    startAgentToolDefinition,
    ({ context: { app, spawnAgent, threadId }, modelCost }) =>
      spawnAgent
        ? createStartAgentTool(app, threadId, spawnAgent, {
            cost: modelCost,
            modelId: app.config.bot.fastModelId,
          })
        : undefined,
    CHILD_AGENTS,
  ),
  stopAgent: staticTool(
    stopAgentToolDefinition,
    ({ context: { app, spawnAgent, threadId } }) =>
      spawnAgent ? createStopAgentTool(app, threadId) : undefined,
    CHILD_AGENTS,
  ),
  archiveAgent: staticTool(
    archiveAgentToolDefinition,
    ({ context: { app, spawnAgent, threadId } }) =>
      spawnAgent ? createArchiveAgentTool(app, threadId) : undefined,
    CHILD_AGENTS,
  ),
  listAgents: {
    definition: ({ app, platform }) =>
      listAgentsToolDefinition(
        app,
        platform === "slack" ? slackThreadSearchChannelFilter : undefined,
      ),
    build: ({ context, modelCost, slack }) =>
      createListAgentsTool(context.app, {
        ...(slack
          ? {
              channels: createSlackThreadSearchChannelPort(
                context.app,
                slack.teamId,
              ),
            }
          : undefined),
        threadId: context.threadId,
        embedder: createThreadSearchEmbedder(context.app, modelCost),
        parentThreadId: context.parentThreadId,
        resolvePersonUserId: async () =>
          (await context.resolveActorIdentity?.())?.user?.id,
      }),
  },
  messageAgent: staticTool(
    messageAgentToolDefinition,
    ({ context: { messageAgent } }) =>
      messageAgent ? createMessageAgentTool(messageAgent) : undefined,
  ),
  [REPLY_TOOL_NAME]: staticTool(
    replyToolDefinition,
    () => createReplyTool(),
    forTurnsThat(
      ({ reply }) => reply,
      `This Turn cannot send a \`${REPLY_TOOL_NAME}\`.`,
    ),
  ),
  [REPORT_BLOCKED_TOOL_NAME]: staticTool(
    reportBlockedToolDefinition(),
    () => createReportBlockedTool(),
    forTurnsThat(
      ({ reportBlocked }) => reportBlocked !== "none",
      "This Turn cannot send a blocked report.",
    ),
  ),
  [NO_REPLY_TOOL_NAME]: staticTool(
    noReplyToolDefinition,
    () => createNoReplyTool(),
    forTurnsThat(
      ({ noReply }) => noReply,
      "An agent's Turn reports to its parent with its final text.",
    ),
  ),
  searchMcpTools: runBuiltTool((run) => {
    const manager = configuredMcpToolManager(run);
    return manager && createSearchMcpToolsTool(manager, run.options.toolState);
  }),
  callMcpTool: runBuiltTool((run) => {
    const manager = configuredMcpToolManager(run);
    return (
      manager &&
      createCallMcpToolTool(
        manager,
        run.options.toolState,
        run.context.workspace,
      )
    );
  }),
});
