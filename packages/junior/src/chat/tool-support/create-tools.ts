import { createSearchInboxItemsTool } from "@/inbox/tools/search";
import { activateAutomationVersionOperation } from "@/automations/operations/activate-automation-version";
import { deleteAutomationOperation } from "@/automations/operations/delete-automation";
import { searchAutomationsOperation } from "@/automations/operations/search-automations";
import { listAutomationVersionsOperation } from "@/automations/operations/list-automation-versions";
import { runAutomationNowOperation } from "@/automations/operations/run-automation-now";
import { saveUserCustomizationOperation } from "@/api/user-customization/operations";
import { createSpaceOperation } from "@/spaces/operations/create-space";
import { listSpacesOperation } from "@/spaces/operations/list-spaces";
import { removeSpaceOperation } from "@/spaces/operations/remove-space";
import { updateSpaceOperation } from "@/spaces/operations/update-space";
import { joinThreadOperation } from "@/threads/operations/join-thread";
import { leaveThreadOperation } from "@/threads/operations/leave-thread";
import { updateThreadOperation } from "@/threads/operations/update-thread";
import {
  getCacheHealthOperation,
  getCacheWarmingSavingsOperation,
} from "@/api/cache-warming/operations";
import { getStatsOperation } from "@/api/system/operations";
import { getThreadStatsOperation } from "@/threads/operations/get-thread-stats";
import { createAgentOperationTool } from "@/chat/tools/operation";
import { resolveChannelCapabilities } from "@/chat/slack/tool-support/channel-capabilities";
import { isEventEmbeddingsEnabled } from "@/threads/event-embedding-config";
import { createThreadEmbedder } from "@/threads/embedding";
import { createBashTool } from "@/chat/tools/sandbox/bash";
import { createCreatePreviewTool } from "@/chat/tools/sandbox/create-preview";
import { recordPreviewOrigin } from "@/personal-tokens/preview-origins";
import { runBestEffort } from "@/chat/logging";
import { createEditFileTool } from "@/chat/tools/sandbox/edit-file";
import { readSandboxFileUpload } from "@/chat/sandbox/file-uploads";
import type { SkillMetadata } from "@/chat/skills";
import { createImageGenerateTool } from "@/chat/tools/web/image-generate";
import { createTranscribeAudioTool } from "@/chat/tools/transcribe-audio";
import { createCallMcpToolTool } from "@/chat/tools/skill/call-mcp-tool";
import { planToolExposure } from "@/chat/tool-exposure";
import { createLoadSkillTool } from "@/chat/tools/skill/load-skill";
import { createSearchMcpToolsTool } from "@/chat/tools/skill/search-mcp-tools";
import { createReadFileTool } from "@/chat/tools/sandbox/read-file";
import { createViewImageTool } from "@/chat/tools/sandbox/view-image";
import { createReportProgressTool } from "@/chat/tools/runtime/report-progress";
import { createListAgentsTool } from "@/chat/tools/runtime/list-agents";
import { createMessageAgentTool } from "@/chat/tools/runtime/message-agent";
import { createStartAgentTool } from "@/chat/tools/runtime/start-agent";
import { createStopAgentTool } from "@/chat/tools/runtime/stop-agent";
import { createArchiveAgentTool } from "@/chat/tools/runtime/archive-agent";
import { createReplyTool } from "@/chat/tools/runtime/reply";
import { createNoReplyTool } from "@/chat/tools/runtime/no-reply";
import { createReportBlockedTool } from "@/chat/tools/runtime/report-blocked";
import { createUpdateInboxItemTool } from "@/inbox/tools/update";
import { createAskUserQuestionTool } from "@/inbox/tools/ask-user-question";
import { REPORT_BLOCKED_TOOL_NAME } from "@/chat/child-agents/blocked-report";
import { NO_REPLY_TOOL_NAME } from "@/chat/no-reply";
import { REPLY_TOOL_NAME } from "@/chat/turn-answer";
import { buildEventCatalog } from "@/chat/events/runtime-catalog";
import { createSlackChannelJoinTool } from "@/chat/slack/tools/channel-join";
import { createSlackChannelListMessagesTool } from "@/chat/slack/tools/channel-list-messages";
import { createOpenCodeChannelTool } from "@/chat/slack/tools/open-code-channel";
import { createCloseCodeChannelTool } from "@/chat/slack/tools/close-code-channel";
import { readCodeChannelOrigin } from "@/chat/slack/code-channel/open";
import { createSlackThreadSearchChannelPort } from "@/chat/slack/tool-support/thread-search";
import { createSlackThreadMessageSearchTool } from "@/chat/slack/tools/thread-message-search";
import { createSlackPublicSearchTool } from "@/chat/slack/tools/public-search";
import {
  getSlackToolContext,
  type SlackPostTarget,
  type SlackToolContext,
} from "@/chat/slack/tool-support/context";
import { slackAttachmentSourceReader } from "@/chat/slack/attachments";
import { slackReactionRenderer } from "@/chat/slack/reactions";
import { createSlackInboxItemToolServices } from "@/chat/slack/inbox-item-tools";
import { createSlackSendFilesTool } from "@/chat/slack/tools/send-files";
import { createSendFilesTool } from "@/chat/tools/send-files";
import { createShowHtmlPageTool } from "@/chat/tools/show-html-page";
import { slackFileDelivery } from "@/chat/slack/tool-support/file-delivery";
import { createAddReactionTool } from "@/chat/tools/add-reaction";
import { createSlackCanvasCreateTool } from "@/chat/slack/tools/canvas/create";
import { createSlackCanvasEditTool } from "@/chat/slack/tools/canvas/edit";
import { createSlackCanvasReadTool } from "@/chat/slack/tools/canvas/read";
import { createSlackCanvasWriteTool } from "@/chat/slack/tools/canvas/write";
import { createSlackListAddItemsTool } from "@/chat/slack/tools/list/add-items";
import { createSlackListCreateTool } from "@/chat/slack/tools/list/create";
import { createSlackListGetItemsTool } from "@/chat/slack/tools/list/get-items";
import { createSlackListUpdateItemTool } from "@/chat/slack/tools/list/update-item";
import { createSlackThreadReadTool } from "@/chat/slack/tools/thread-read";
import { createUserLookupTool } from "@/chat/tools/user-lookup";
import { userLookupIdentityProviders } from "@/chat/identities/lookup-providers";
import { createSystemTimeTool } from "@/chat/tools/system-time";
import { createSubmitFeedbackTool } from "@/chat/tools/submit-feedback";
import { createRunOperatorSqlTool } from "@/chat/tools/operator-sql";
import { createSetConfigurationTool } from "@/chat/tools/set-configuration";
import type { TurnBehavior } from "@/threads/kind-behavior";
import type {
  AnyToolDefinition,
  ToolRegistry,
} from "@/chat/tool-support/definition";
import {
  coreToolSlots,
  type RunBuiltToolSlot,
  type StaticToolName,
} from "@/chat/tool-support/registry";
import {
  automationToolContext,
  automationToolsDisabledReason,
  type AutomationToolContext,
} from "@/automations/tool-access";
import { createAutomationTool } from "@/automations/tools/create";
import { createListAutomationRunsTool } from "@/automations/tools/list-runs";
import { createUpdateAutomationTool } from "@/automations/tools/update";
import type { EventCatalog } from "@/chat/events/catalog";
import { createListWatchesTool } from "@/chat/tools/list-watches";
import { createSearchEventTypesTool } from "@/chat/tools/search-event-types";
import { createStopWatchingResourcesTool } from "@/chat/tools/stop-watches";
import { createWatchTimerTool } from "@/chat/tools/watch-timer";
import { createWatchEventsTool } from "@/chat/tools/watch-events";
import { createPublishImageTool } from "@/chat/tools/publish-image";
import { createCreateArtifactTool } from "@/artifacts/tools/create-artifact";
import { createOpenArtifactPreviewTool } from "@/artifacts/tools/open-artifact-preview";
import type { PreviewToolArgs } from "@/artifacts/open-preview";
import { createPublishArtifactTool } from "@/artifacts/tools/publish-artifact";
import { createUnpublishArtifactTool } from "@/artifacts/tools/unpublish-artifact";
import {
  artifactToolConfig,
  type ArtifactToolArgs,
} from "@/artifacts/tool-support";
import { createUnpublishImageTool } from "@/chat/tools/unpublish-image";
import { createLoadAttachmentTool } from "@/chat/tools/load-attachment";
import { createReadThreadEventTool } from "@/chat/tools/read-thread-event";
import { createSearchThreadEventsTool } from "@/chat/tools/search-thread-events";
import type {
  ToolHooks,
  ToolRuntimeContext,
  ToolState,
} from "@/chat/tool-support/types";
import type { PluginSandbox } from "@sentry/junior-plugin-api";
import { getPluginTools } from "@/chat/plugins/hooks/tools";
import { createWebFetchTool } from "@/chat/tools/web/fetch-tool";
import { systemHostnameLookup } from "@/chat/tool-support/web/network";
import { createWebSearchTool } from "@/chat/tools/web/search";
import { createWriteFileTool } from "@/chat/tools/sandbox/write-file";
import { workspaceProviderNames } from "@/workspaces/tool-support";
import { createWorkspaceTool } from "@/workspaces/tools/create";
import { createDeleteWorkspaceTool } from "@/workspaces/tools/delete";
import { createListWorkspacesTool } from "@/workspaces/tools/list";
import { createSwitchWorkspaceTool } from "@/workspaces/tools/switch";
import { createUpdateWorkspaceTool } from "@/workspaces/tools/update";

export function createToolState(): ToolState {
  const operationResultCache = new Map<string, unknown>();
  return {
    getOperationResult: <T>(operationKey: string): T | undefined =>
      operationResultCache.get(operationKey) as T | undefined,
    setOperationResult: async (operationKey: string, result: unknown) => {
      operationResultCache.set(operationKey, result);
    },
  };
}

export type { ToolHooks, ToolRuntimeContext };

export interface CreateToolsOptions {
  automationSkills?: readonly SkillMetadata[];
  pluginSandbox?: PluginSandbox;
  toolState: ToolState;
}

type ModelCost = { threadId: string; turnId?: string };

interface ToolRun {
  availableSkills: SkillMetadata[];
  hooks: ToolHooks;
  context: ToolRuntimeContext;
  listedTools: TurnBehavior["tools"];
  options: CreateToolsOptions;
  state: ToolState;
  slack: SlackToolContext | undefined;
  catalog: EventCatalog;
  modelCost: ModelCost;
  canSendFilesToActiveThread: boolean;
  automation: AutomationToolContext;
  automationDisabledReason: string | undefined;
  inboxItemServices: () => ReturnType<typeof createSlackInboxItemToolServices>;
  catalogTools: () => Record<string, AnyToolDefinition>;
}

type ToolBinder = (run: ToolRun) => AnyToolDefinition | undefined;

function workspaceWriteTool(
  run: ToolRun,
  build: (providers: [string, ...string[]]) => AnyToolDefinition,
): AnyToolDefinition | undefined {
  const providers = workspaceProviderNames(run.context.app);
  return run.context.workspaces && providers ? build(providers) : undefined;
}

function threadSearchEmbedder(run: ToolRun) {
  return createThreadEmbedder(run.context.app, {
    modelId: run.context.app.config.bot.embeddingModelId,
    cost: {
      threadId: run.context.threadId,
      ...(run.context.turnId ? { turnId: run.context.turnId } : undefined),
    },
    operation: "conversation_search_embedding",
  });
}

function forkSlackTool(
  tool: AnyToolDefinition | undefined,
): AnyToolDefinition | undefined {
  return (
    tool &&
    withDisabledReason(
      tool,
      "This Thread replies on the web, so it cannot use Slack tools.",
    )
  );
}

function forkRunBuiltTool(
  build: ToolBinder,
  run: ToolRun,
  forkRun: ToolRun,
): AnyToolDefinition | undefined {
  const listed = build(forkRun);
  return listed && (build(run) ?? forkSlackTool(listed));
}

function postsNothingReason(post: SlackPostTarget): string | undefined {
  return post.answersInThread
    ? "This Turn answers in its Thread and posts nothing to Slack."
    : undefined;
}

function withDisabledReason(
  tool: AnyToolDefinition,
  reason: string | undefined,
): AnyToolDefinition {
  return reason ? { ...tool, disabledReason: reason } : tool;
}

function slackOf(run: ToolRun): SlackToolContext {
  if (!run.slack) throw new Error("Slack tool bound without a Slack context");
  return run.slack;
}

function configuredMcpToolManager(run: ToolRun) {
  const manager = run.context.mcpToolManager;
  return manager && manager.getAvailableProviderCatalog().length > 0
    ? manager
    : undefined;
}

function isPublic(run: ToolRun): boolean {
  return run.context.threadPrivacy === "public";
}

const STATIC_TOOL_BINDERS = {
  reportProgress: () => createReportProgressTool(),
  systemTime: () => createSystemTimeTool(),
  submitFeedback: (run) => createSubmitFeedbackTool(run.context),
  bash: () => createBashTool(),
  readFile: () => createReadFileTool(),
  editFile: () => createEditFileTool(),
  writeFile: () => createWriteFileTool(),
  webSearch: (run) =>
    createWebSearchTool(
      run.context.app,
      run.context.app.config.bot.webSearchModelId,
      run.modelCost,
      run.hooks.toolOverrides?.webSearch,
    ),
  webFetch: (run) =>
    createWebFetchTool(run.hooks, {
      canSendFilesToActiveThread: run.canSendFilesToActiveThread,
      lookup: systemHostnameLookup,
    }),
  watchTimer: (run) => createWatchTimerTool(run.context),
  searchEventTypes: (run) => createSearchEventTypesTool(run.catalog),
  watchEvents: (run) => createWatchEventsTool(run.context, run.catalog),
  listWatches: (run) => createListWatchesTool(run.context),
  stopWatchingResources: (run) => createStopWatchingResourcesTool(run.context),
  searchAutomations: (run) =>
    withDisabledReason(
      createAgentOperationTool(searchAutomationsOperation, run.context),
      run.automationDisabledReason,
    ),
  deleteAutomation: (run) =>
    withDisabledReason(
      createAgentOperationTool(deleteAutomationOperation, run.context),
      run.automationDisabledReason,
    ),
  runAutomationNow: (run) =>
    withDisabledReason(
      createAgentOperationTool(runAutomationNowOperation, run.context),
      run.automationDisabledReason,
    ),

  listAutomationRuns: (run) =>
    createListAutomationRunsTool({
      app: run.context.app,
      threadId: run.context.threadId,
      db: run.context.app.sql.db(),
      embedder: threadSearchEmbedder(run),
    }),
  listAutomationVersions: (run) =>
    withDisabledReason(
      createAgentOperationTool(listAutomationVersionsOperation, run.context),
      run.automationDisabledReason,
    ),
  activateAutomationVersion: (run) =>
    withDisabledReason(
      createAgentOperationTool(activateAutomationVersionOperation, run.context),
      run.automationDisabledReason,
    ),
  createWorkspace: (run) =>
    workspaceWriteTool(run, (providers) =>
      createWorkspaceTool(run.context.app, providers),
    ),
  updateWorkspace: (run) =>
    workspaceWriteTool(run, (providers) =>
      createUpdateWorkspaceTool(run.context.app, providers),
    ),
  deleteWorkspace: (run) =>
    workspaceWriteTool(run, () => createDeleteWorkspaceTool(run.context.app)),
  listWorkspaces: ({ context: { app, workspaces } }) =>
    workspaces ? createListWorkspacesTool(app, workspaces) : undefined,
  switchWorkspace: ({ context: { app, threadId, workspaces } }) =>
    workspaces
      ? createSwitchWorkspaceTool(app, { threadId, workspaces })
      : undefined,
  runOperatorSql: (run) =>
    isPublic(run) ? undefined : createRunOperatorSqlTool(run.context.app),
  saveUserCustomization: (run) =>
    createAgentOperationTool(saveUserCustomizationOperation, run.context),
  joinThread: (run) =>
    createAgentOperationTool(joinThreadOperation, run.context),
  leaveThread: (run) =>
    createAgentOperationTool(leaveThreadOperation, run.context),
  listSpaces: (run) =>
    createAgentOperationTool(listSpacesOperation, run.context),
  createSpace: (run) =>
    createAgentOperationTool(createSpaceOperation, run.context),
  removeSpace: (run) =>
    createAgentOperationTool(removeSpaceOperation, run.context),
  updateSpace: (run) =>
    createAgentOperationTool(updateSpaceOperation, run.context),
  setConfiguration: (run) =>
    withDisabledReason(
      createSetConfigurationTool(run.context),
      run.context.locationConfiguration || run.context.spaceId
        ? undefined
        : "This conversation has no Slack channel or Space, so it has no configuration to change.",
    ),
  updateThread: (run) =>
    createAgentOperationTool(updateThreadOperation, run.context),
  searchThreadEvents: (run) =>
    createSearchThreadEventsTool(
      run.context,
      isEventEmbeddingsEnabled(run.context.app)
        ? {
            embedder: createThreadEmbedder(run.context.app, {
              modelId: run.context.app.config.bot.embeddingModelId,
              cost: {
                threadId: run.context.threadId,
                ...(run.context.turnId
                  ? { turnId: run.context.turnId }
                  : undefined),
              },
              operation: "conversation_search_embedding",
            }),
          }
        : undefined,
    ),
  readThreadEvent: (run) => createReadThreadEventTool(run.context),
  startAgent: (run) =>
    run.context.spawnAgent
      ? createStartAgentTool(
          run.context.app,
          run.context.threadId,
          run.context.spawnAgent,
          {
            cost: run.modelCost,
            modelId: run.context.app.config.bot.fastModelId,
          },
        )
      : undefined,
  stopAgent: (run) =>
    run.context.spawnAgent
      ? createStopAgentTool(run.context.app, run.context.threadId)
      : undefined,
  archiveAgent: (run) =>
    run.context.spawnAgent
      ? createArchiveAgentTool(run.context.app, run.context.threadId)
      : undefined,
  listAgents: (run) =>
    createListAgentsTool(run.context.app, {
      ...(run.slack
        ? {
            channels: createSlackThreadSearchChannelPort(
              run.context.app,
              run.slack.teamId,
            ),
          }
        : undefined),
      threadId: run.context.threadId,
      embedder: threadSearchEmbedder(run),
      parentThreadId: run.context.parentThreadId,
      resolvePersonUserId: async () =>
        (await run.context.resolveActorIdentity?.())?.user?.id,
    }),
  messageAgent: (run) =>
    run.context.messageAgent
      ? createMessageAgentTool(run.context.messageAgent)
      : undefined,
  [REPLY_TOOL_NAME]: () => createReplyTool(),
  [REPORT_BLOCKED_TOOL_NAME]: () => createReportBlockedTool(),
  [NO_REPLY_TOOL_NAME]: () => createNoReplyTool(),
  slackCanvasRead: (run) => createSlackCanvasReadTool(run.context.app),
  slackCanvasEdit: (run) =>
    createSlackCanvasEditTool(run.context.app, run.state),
  slackCanvasWrite: (run) =>
    createSlackCanvasWriteTool(run.context.app, run.state),
  slackThreadRead: (run) =>
    createSlackThreadReadTool(run.context.app, run.slack, {
      threadId: run.context.threadId,
      db: run.context.app.sql,
    }),
  slackChannelJoin: (run) =>
    createSlackChannelJoinTool(run.context.app, slackOf(run)),
  openCodeChannel: (run) => {
    const origin = readCodeChannelOrigin(run.context.source);
    const { messageAgent, threadId, turnId } = run.context;
    return origin && messageAgent && turnId && isPublic(run)
      ? createOpenCodeChannelTool(run.context.app, {
          threadId,
          messageAgent,
          origin,
          turnId,
        })
      : undefined;
  },
  closeCodeChannel: (run) =>
    isPublic(run)
      ? createCloseCodeChannelTool(run.context.app, {
          threadId: run.context.threadId,
        })
      : undefined,
  searchConversationMessages: (run) =>
    isPublic(run)
      ? createSlackThreadMessageSearchTool(
          run.context.app,
          slackOf(run).teamId,
          run.context.threadId,
        )
      : undefined,
  slackPublicSearch: (run) =>
    withDisabledReason(
      createSlackPublicSearchTool(
        run.context.app,
        run.context.slackActionToken,
      ),
      run.context.slackActionToken
        ? undefined
        : "Slack gives a search token only for a new message or mention.",
    ),
  userLookup: (run) =>
    createUserLookupTool(
      run.context.app,
      slackOf(run).teamId,
      userLookupIdentityProviders(run.context.app),
      run.context.egress,
    ),
  slackListCreate: (run) =>
    createSlackListCreateTool(run.context.app, run.state),
  slackListAddItems: (run) =>
    createSlackListAddItemsTool(run.context.app, run.state),
  slackListGetItems: (run) => createSlackListGetItemsTool(run.context.app),
  slackListUpdateItem: (run) =>
    createSlackListUpdateItemTool(run.context.app, run.state),
  slackChannelListMessages: (run) =>
    createSlackChannelListMessagesTool(run.context.app, slackOf(run)),
  askUserQuestion: (run) =>
    createAskUserQuestionTool(run.context, run.inboxItemServices()),
  searchInboxItems: (run) =>
    createSearchInboxItemsTool(run.context, run.inboxItemServices()),
  updateInboxItem: (run) =>
    createUpdateInboxItemTool(run.context, run.inboxItemServices()),
  getStats: (run) => createAgentOperationTool(getStatsOperation, run.context),
  getCacheWarmingSavings: (run) =>
    createAgentOperationTool(getCacheWarmingSavingsOperation, run.context),
  getCacheHealth: (run) =>
    createAgentOperationTool(getCacheHealthOperation, run.context),
  getThreadStats: (run) =>
    createAgentOperationTool(getThreadStatsOperation, run.context),
} satisfies Record<StaticToolName, ToolBinder>;

type TurnTools = TurnBehavior["tools"];

const INBOX_LIMIT = (turnTools: TurnTools) =>
  turnTools.inbox
    ? undefined
    : `A child agent cannot use the Inbox. Use ${REPORT_BLOCKED_TOOL_NAME} to tell the parent agent what needs a person.`;

const TURN_TOOL_LIMITS: Partial<
  Record<StaticToolName, (turnTools: TurnTools) => string | undefined>
> = {
  [REPLY_TOOL_NAME]: (turnTools) =>
    turnTools.reply
      ? undefined
      : `This Turn cannot send a \`${REPLY_TOOL_NAME}\`.`,
  [REPORT_BLOCKED_TOOL_NAME]: (turnTools) =>
    turnTools.reportBlocked === "none"
      ? "This Turn cannot send a blocked report."
      : undefined,
  [NO_REPLY_TOOL_NAME]: (turnTools) =>
    turnTools.noReply
      ? undefined
      : "An agent's Turn reports to its parent with its final text.",
  openCodeChannel: (turnTools) =>
    turnTools.postsToLocation
      ? undefined
      : "Only a Turn that posts to its Location can open a code channel.",
  closeCodeChannel: (turnTools) =>
    turnTools.postsToLocation
      ? undefined
      : "Only a Turn that posts to its Location can close a code channel.",
  saveUserCustomization: (turnTools) =>
    turnTools.userCustomization
      ? undefined
      : "Only a person's Turn can change user customization.",
  joinThread: (turnTools) =>
    turnTools.joinLeave
      ? undefined
      : "Only a person's Turn can join a conversation.",
  leaveThread: (turnTools) =>
    turnTools.joinLeave
      ? undefined
      : "Only a person's Turn can leave a conversation.",
  createSpace: (turnTools) =>
    turnTools.settings ? undefined : "Only a person's request makes a Space.",
  removeSpace: (turnTools) =>
    turnTools.settings ? undefined : "Only a person's request removes a Space.",
  updateSpace: (turnTools) =>
    turnTools.settings ? undefined : "Only a person's request changes a Space.",
  setConfiguration: (turnTools) =>
    turnTools.settings
      ? undefined
      : "Only a person's request changes configuration.",
  updateThread: (turnTools) =>
    turnTools.settings
      ? undefined
      : "Only a person's request changes a conversation.",
  askUserQuestion: INBOX_LIMIT,
  searchInboxItems: INBOX_LIMIT,
  updateInboxItem: INBOX_LIMIT,
};

function artifactToolArgs(run: ToolRun): ArtifactToolArgs | undefined {
  const config = artifactToolConfig(run.context.app);
  const { resolveActorIdentity, runActorCommand } = run.context;
  return config && runActorCommand
    ? {
        app: run.context.app,
        threadId: run.context.threadId,
        ...config,
        resolveUser: async () => {
          const actor = await resolveActorIdentity?.();
          return actor?.user
            ? {
                id: actor.user.id,
                name:
                  actor.user.displayName ??
                  actor.identity.displayName ??
                  actor.user.email,
              }
            : undefined;
        },
        runActorCommand,
        workspace: run.context.workspace,
      }
    : undefined;
}

function artifactPreviewToolArgs(run: ToolRun): PreviewToolArgs | undefined {
  const artifacts = artifactToolArgs(run);
  const { workspace } = run.context;
  const createPreview = workspace.createPreview?.bind(workspace);
  const activeSandboxId = workspace.activeSandboxId?.bind(workspace);
  return artifacts && createPreview && activeSandboxId
    ? { ...artifacts, activeSandboxId, createPreview }
    : undefined;
}

function attachmentStore(run: ToolRun) {
  const storage = run.context.attachmentStorage;
  return storage
    ? {
        threadId: run.context.threadId,
        db: run.context.app.sql,
        storage,
      }
    : undefined;
}

const RUN_BUILT_TOOL_BUILDERS = {
  loadSkill: (run) =>
    createLoadSkillTool(run.context.app, run.availableSkills, {
      onSkillLoaded: run.hooks.onSkillLoaded,
      catalogTools: run.catalogTools,
    }),
  createAutomation: (run) =>
    withDisabledReason(
      createAutomationTool(
        run.context.app,
        run.automation,
        run.catalog,
        run.options.automationSkills ?? [],
      ),
      run.automationDisabledReason,
    ),
  updateAutomation: (run) =>
    withDisabledReason(
      createUpdateAutomationTool(
        run.context.app,
        run.automation,
        run.catalog,
        run.options.automationSkills ?? [],
      ),
      run.automationDisabledReason,
    ),
  createPreview: (run) => {
    const { context } = run;
    const createPreview = context.workspace.createPreview?.bind(
      context.workspace,
    );
    if (!createPreview) return undefined;
    return createCreatePreviewTool(async (port) => {
      const url = await createPreview(port);
      await runBestEffort(async () => {
        const owner = (await context.resolveActorIdentity?.())?.user;
        if (owner)
          await recordPreviewOrigin(context.app, {
            ownerEmail: owner.email,
            url,
          });
      }, "sandbox.preview_origin.record.failed");
      return url;
    });
  },
  viewImage: (run) =>
    run.context.supportsImageInput
      ? createViewImageTool(
          run.context.workspace,
          run.context.supportsImageInput,
          run.hooks.toolOverrides?.viewImage,
        )
      : undefined,
  imageGenerate: (run) =>
    run.hooks.writeGeneratedFiles
      ? createImageGenerateTool(
          run.context.app,
          { writeGeneratedFiles: run.hooks.writeGeneratedFiles },
          {
            enrichmentModelId: run.context.app.config.bot.fastModelId,
            modelId: run.context.app.config.bot.imageGenerationModelId,
            canSendFilesToActiveThread: run.canSendFilesToActiveThread,
            modelCost: run.modelCost,
            sandbox: run.context.workspace,
          },
          run.hooks.toolOverrides?.imageGenerate,
        )
      : undefined,
  localSendFiles: (run) => {
    const attachments = attachmentStore(run);
    if (run.slack?.post || !attachments) return undefined;
    return createSendFilesTool(
      run.context.app,
      run.state,
      (input) => readSandboxFileUpload(run.context.workspace, input),
      attachments,
    );
  },
  showHtmlPage: (run) => {
    const attachments = attachmentStore(run);
    if (!attachments) return undefined;
    const post = run.slack?.post;
    return createShowHtmlPageTool(
      run.context.app,
      run.state,
      attachments,
      post && resolveChannelCapabilities(post.locationChannelId).canSendFiles
        ? slackFileDelivery(run.context.app, post, run.context.threadId, true)
        : undefined,
    );
  },
  loadAttachment: (run) => {
    const attachments = attachmentStore(run);
    return attachments
      ? createLoadAttachmentTool({
          ...attachments,
          ...(run.slack
            ? {
                readAttachmentSource: slackAttachmentSourceReader(
                  run.context.app,
                ),
              }
            : undefined),
          workspace: run.context.workspace,
        })
      : undefined;
  },
  publishImage: (run) => {
    const attachments = attachmentStore(run);
    return attachments
      ? createPublishImageTool(run.context.app, {
          ...attachments,
          workspace: run.context.workspace,
        })
      : undefined;
  },
  createArtifact: (run) => {
    const artifacts = artifactPreviewToolArgs(run);
    return artifacts ? createCreateArtifactTool(artifacts) : undefined;
  },
  publishArtifact: (run) => {
    const artifacts = artifactToolArgs(run);
    const storage = run.context.attachmentStorage;
    return artifacts && storage
      ? createPublishArtifactTool({ ...artifacts, storage })
      : undefined;
  },
  openArtifactPreview: (run) => {
    const artifacts = artifactPreviewToolArgs(run);
    return artifacts ? createOpenArtifactPreviewTool(artifacts) : undefined;
  },
  unpublishArtifact: (run) => {
    const artifacts = artifactToolArgs(run);
    return artifacts ? createUnpublishArtifactTool(artifacts) : undefined;
  },
  unpublishImage: (run) =>
    run.context.attachmentStorage
      ? createUnpublishImageTool({
          threadId: run.context.threadId,
          db: run.context.app.sql,
        })
      : undefined,
  transcribeAudio: (run) => {
    const storage = run.context.attachmentStorage;
    const createDownloadUrl = storage?.createDownloadUrl?.bind(storage);
    return storage && createDownloadUrl
      ? createTranscribeAudioTool(run.context.app, {
          threadId: run.context.threadId,
          db: run.context.app.sql,
          modelCost: run.modelCost,
          modelId: run.context.app.config.bot.transcriptionModelId,
          ...(run.slack
            ? {
                readAttachmentSource: slackAttachmentSourceReader(
                  run.context.app,
                ),
              }
            : undefined),
          storage: { ...storage, createDownloadUrl },
          workspace: run.context.workspace,
        })
      : undefined;
  },
  searchMcpTools: (run) => {
    const manager = configuredMcpToolManager(run);
    return manager ? createSearchMcpToolsTool(manager, run.state) : undefined;
  },
  callMcpTool: (run) => {
    const manager = configuredMcpToolManager(run);
    return manager
      ? createCallMcpToolTool(manager, run.state, run.context.workspace)
      : undefined;
  },
  slackCanvasCreate: (run) => {
    const post = run.slack?.post;
    if (!post) return undefined;
    return resolveChannelCapabilities(post.destinationChannelId).canCreateCanvas
      ? withDisabledReason(
          createSlackCanvasCreateTool(run.context.app, post, run.state),
          postsNothingReason(post),
        )
      : undefined;
  },
  sendFiles: (run) => {
    const post = run.slack?.post;
    if (!post) return undefined;
    if (!resolveChannelCapabilities(post.locationChannelId).canSendFiles)
      return undefined;
    return createSlackSendFilesTool(
      run.context.app,
      post,
      run.state,
      (input) => readSandboxFileUpload(run.context.workspace, input),
      run.context.threadId,
      attachmentStore(run),
    );
  },
  addReaction: (run) => {
    const { threadId, requesterMessageId } = run.context;
    const target = requesterMessageId
      ? { threadId, messageId: requesterMessageId }
      : undefined;
    const post = run.slack?.post;
    const renderer =
      post?.messageChannelId &&
      post.messageTs &&
      !post.answersInThread &&
      resolveChannelCapabilities(post.locationChannelId).canAddReactions
        ? slackReactionRenderer(run.context.app, {
            channelId: post.messageChannelId,
            threadId,
            messageTs: post.messageTs,
          })
        : undefined;
    return withDisabledReason(
      createAddReactionTool(run.context.app, target, renderer),
      target || renderer
        ? undefined
        : "It needs a person's message in this Turn to react to.",
    );
  },
} satisfies Record<RunBuiltToolSlot, ToolBinder>;

function once<T>(build: () => T): () => T {
  let value: { current: T } | undefined;
  return () => (value ??= { current: build() }).current;
}

export function createTools(
  availableSkills: SkillMetadata[],
  hooks: ToolHooks = {},
  context: ToolRuntimeContext,
  options: CreateToolsOptions,
) {
  const slack = getSlackToolContext(context);
  const listedTools = context.listedTools ?? context.turnTools;
  const tools: ToolRegistry = {};
  const run: ToolRun = {
    availableSkills,
    hooks,
    context,
    listedTools,
    options,
    state: options.toolState,
    slack,
    catalog: buildEventCatalog(context.app),
    modelCost: {
      threadId: context.threadId,
      ...(context.turnId ? { turnId: context.turnId } : undefined),
    },
    canSendFilesToActiveThread: Boolean(
      slack?.post
        ? resolveChannelCapabilities(slack.post.locationChannelId).canSendFiles
        : context.attachmentStorage,
    ),
    automation: automationToolContext(context),
    automationDisabledReason: automationToolsDisabledReason(context),
    inboxItemServices: once(() =>
      createSlackInboxItemToolServices(context.app),
    ),
    catalogTools: () => planToolExposure(tools).catalogTools,
  };

  const forkSlack =
    !slack && context.forkPromptLocation
      ? getSlackToolContext({
          ...context,
          location: context.forkPromptLocation,
        })
      : undefined;
  const forkRun = forkSlack ? { ...run, slack: forkSlack } : undefined;
  const ownStaticTools = new Set(
    forkRun
      ? coreToolSlots({ app: context.app, platform: "local", listedTools }).map(
          (slot) => slot.name,
        )
      : [],
  );
  for (const slot of coreToolSlots({
    app: context.app,
    platform: slack || forkSlack ? "slack" : "local",
    listedTools,
  })) {
    const tool =
      slot.kind === "static"
        ? forkRun && !ownStaticTools.has(slot.name)
          ? forkSlackTool(STATIC_TOOL_BINDERS[slot.name](forkRun))
          : STATIC_TOOL_BINDERS[slot.name](run)
        : forkRun
          ? forkRunBuiltTool(RUN_BUILT_TOOL_BUILDERS[slot.slot], run, forkRun)
          : RUN_BUILT_TOOL_BUILDERS[slot.slot](run);
    if (!tool) continue;
    tools[slot.name] =
      slot.kind === "static"
        ? withDisabledReason(
            tool,
            TURN_TOOL_LIMITS[slot.name]?.(context.turnTools),
          )
        : tool;
  }

  const pluginTools = getPluginTools(context, options.pluginSandbox);
  for (const [name, pluginTool] of Object.entries(pluginTools)) {
    if (tools[name]) {
      throw new Error(`Plugin tool "${name}" conflicts with a core tool`);
    }
    tools[name] = pluginTool;
  }

  return tools;
}
