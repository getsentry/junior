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
import { agentOperationToolDefinition } from "@/chat/tools/operation";
import type { AppContext } from "@/app/context-types";
import { searchInboxItemsToolDefinition } from "@/inbox/tools/search";
import type { Platform } from "@sentry/junior-plugin-api";
import type { ZodTypeAny } from "zod";
import { REPORT_BLOCKED_TOOL_NAME } from "@/chat/child-agents/blocked-report";
import { listAutomationRunsToolDefinition } from "@/automations/tools/list-runs";
import { LISTED_TURN_TOOLS, type TurnBehavior } from "@/threads/kind-behavior";
import { buildEventCatalog } from "@/chat/events/runtime-catalog";
import { hasEventCatalogEntries } from "@/chat/events/catalog";
import { isExperimentalFeatureEnabled } from "@/chat/experimental";
import { NO_REPLY_TOOL_NAME } from "@/chat/no-reply";
import { getStaticPluginToolDefinitions } from "@/chat/plugins/hooks/tools";
import { slackCanvasEditToolDefinition } from "@/chat/slack/tools/canvas/edit";
import { slackCanvasReadToolDefinition } from "@/chat/slack/tools/canvas/read";
import { slackCanvasWriteToolDefinition } from "@/chat/slack/tools/canvas/write";
import { slackChannelJoinToolDefinition } from "@/chat/slack/tools/channel-join";
import { slackChannelListMessagesToolDefinition } from "@/chat/slack/tools/channel-list-messages";
import { openCodeChannelToolDefinition } from "@/chat/slack/tools/open-code-channel";
import { closeCodeChannelToolDefinition } from "@/chat/slack/tools/close-code-channel";
import { slackThreadSearchChannelFilter } from "@/chat/slack/tool-support/thread-search";
import { searchThreadMessagesToolDefinition } from "@/chat/slack/tools/thread-message-search";
import { slackListAddItemsToolDefinition } from "@/chat/slack/tools/list/add-items";
import { slackListCreateToolDefinition } from "@/chat/slack/tools/list/create";
import { slackListGetItemsToolDefinition } from "@/chat/slack/tools/list/get-items";
import { slackListUpdateItemToolDefinition } from "@/chat/slack/tools/list/update-item";
import { slackPublicSearchToolDefinition } from "@/chat/slack/tools/public-search";
import { slackThreadReadToolDefinition } from "@/chat/slack/tools/thread-read";
import {
  type StaticZodToolDefinition,
  zodTool,
} from "@/chat/tool-support/zod-tool";
import { setConfigurationToolDefinition } from "@/chat/tools/set-configuration";
import type { ToolRegistry } from "@/chat/tool-support/definition";
import { listWatchesToolDefinition } from "@/chat/tools/list-watches";
import { runOperatorSqlToolDefinition } from "@/chat/tools/operator-sql";
import { readThreadEventToolDefinition } from "@/chat/tools/read-thread-event";
import { updateInboxItemToolDefinition } from "@/inbox/tools/update";
import {
  askUserQuestionToolDefinition,
  leadAskUserQuestionToolDefinition,
} from "@/inbox/tools/ask-user-question";
import { archiveAgentToolDefinition } from "@/chat/tools/runtime/archive-agent";
import {
  messageAgentToolDefinition,
  leadMessageAgentToolDefinition,
} from "@/chat/tools/runtime/message-agent";
import { noReplyToolDefinition } from "@/chat/tools/runtime/no-reply";
import { reactToolDefinition } from "@/lead/tools/react";
import { leadReplyToolDefinition } from "@/lead/tools/reply";
import { leadAllowsTool } from "@/lead/allowed";
import { replyToolDefinition } from "@/chat/tools/runtime/reply";
import { reportBlockedToolDefinition } from "@/chat/tools/runtime/report-blocked";
import { reportProgressToolDefinition } from "@/chat/tools/runtime/report-progress";
import { listAgentsToolDefinition } from "@/chat/tools/runtime/list-agents";
import {
  startAgentToolDefinition,
  leadStartAgentToolDefinition,
} from "@/chat/tools/runtime/start-agent";
import { stopAgentToolDefinition } from "@/chat/tools/runtime/stop-agent";
import { bashToolDefinition } from "@/chat/tools/sandbox/bash";
import { editFileToolDefinition } from "@/chat/tools/sandbox/edit-file";
import { readFileToolDefinition } from "@/chat/tools/sandbox/read-file";
import { writeFileToolDefinition } from "@/chat/tools/sandbox/write-file";
import { searchThreadEventsToolDefinition } from "@/chat/tools/search-thread-events";
import { searchEventTypesToolDefinition } from "@/chat/tools/search-event-types";
import { stopWatchingResourcesToolDefinition } from "@/chat/tools/stop-watches";
import { systemTimeToolDefinition } from "@/chat/tools/system-time";
import { submitFeedbackToolDefinition } from "@/chat/tools/submit-feedback";
import { userLookupToolDefinition } from "@/chat/tools/user-lookup";
import { userLookupIdentityProviders } from "@/chat/identities/lookup-providers";
import { watchEventsToolDefinition } from "@/chat/tools/watch-events";
import { watchTimerToolDefinition } from "@/chat/tools/watch-timer";
import { webFetchToolDefinition } from "@/chat/tools/web/fetch-tool";
import { webSearchToolDefinition } from "@/chat/tools/web/search";
import { REPLY_TOOL_NAME } from "@/chat/turn-answer";
import { workspaceProviderNames } from "@/workspaces/tool-support";
import { createWorkspaceToolDefinition } from "@/workspaces/tools/create";
import { deleteWorkspaceToolDefinition } from "@/workspaces/tools/delete";
import { listWorkspacesToolDefinition } from "@/workspaces/tools/list";
import { switchWorkspaceToolDefinition } from "@/workspaces/tools/switch";
import { updateWorkspaceToolDefinition } from "@/workspaces/tools/update";

export interface ToolDefinitionsKey {
  platform: Platform;
}

export interface ToolRegistryScope {
  lead?: boolean | undefined;
  app: Pick<
    AppContext,
    "config" | "plugins" | "slackUsers" | "sql" | "state" | "stores"
  >;
  platform: Platform;
  listedTools: TurnBehavior["tools"];
}

interface StaticToolEntry {
  when?: (scope: ToolRegistryScope) => boolean;
  definition: (scope: ToolRegistryScope) => StaticZodToolDefinition;
}

interface RunBuiltToolEntry {
  runBuilt: true;
  name?: string;
}

const RUN_BUILT = { runBuilt: true } as const;

function always(definition: StaticZodToolDefinition): StaticToolEntry {
  return { definition: () => definition };
}

const slackOnly = ({ platform }: ToolRegistryScope) => platform === "slack";
const hasEvents = ({ app }: ToolRegistryScope) =>
  hasEventCatalogEntries(buildEventCatalog(app));
const hasChildAgents = ({ listedTools }: ToolRegistryScope) =>
  listedTools.agents === "children" ||
  listedTools.agents === "children_and_parent";

function workspaceWriteTool(
  definition: (providers: [string, ...string[]]) => StaticZodToolDefinition,
): StaticToolEntry {
  return {
    when: ({ app }) => workspaceProviderNames(app) !== undefined,
    definition: ({ app }) => definition(workspaceProviderNames(app)!),
  };
}

const CORE_TOOLS = {
  loadSkill: RUN_BUILT,
  reportProgress: always(reportProgressToolDefinition),
  systemTime: always(systemTimeToolDefinition),
  submitFeedback: always(submitFeedbackToolDefinition),
  bash: always(bashToolDefinition),
  readFile: always(readFileToolDefinition),
  editFile: always(editFileToolDefinition),
  writeFile: always(writeFileToolDefinition),
  webSearch: always(webSearchToolDefinition),
  webFetch: always(webFetchToolDefinition),
  watchTimer: always(watchTimerToolDefinition),
  searchEventTypes: {
    when: hasEvents,
    definition: ({ app }) =>
      searchEventTypesToolDefinition(buildEventCatalog(app)),
  },
  watchEvents: {
    when: hasEvents,
    definition: ({ app }) => watchEventsToolDefinition(buildEventCatalog(app)),
  },
  listWatches: always(listWatchesToolDefinition),
  stopWatchingResources: always(stopWatchingResourcesToolDefinition),
  createAutomation: RUN_BUILT,
  searchAutomations: always(
    agentOperationToolDefinition(searchAutomationsOperation),
  ),
  updateAutomation: RUN_BUILT,
  deleteAutomation: always(
    agentOperationToolDefinition(deleteAutomationOperation),
  ),
  runAutomationNow: always(
    agentOperationToolDefinition(runAutomationNowOperation),
  ),
  listAutomationRuns: always(listAutomationRunsToolDefinition),
  listAutomationVersions: always(
    agentOperationToolDefinition(listAutomationVersionsOperation),
  ),
  activateAutomationVersion: always(
    agentOperationToolDefinition(activateAutomationVersionOperation),
  ),
  createWorkspace: workspaceWriteTool(createWorkspaceToolDefinition),
  updateWorkspace: workspaceWriteTool(updateWorkspaceToolDefinition),
  deleteWorkspace: workspaceWriteTool(() => deleteWorkspaceToolDefinition),
  listWorkspaces: always(listWorkspacesToolDefinition),
  switchWorkspace: always(switchWorkspaceToolDefinition),
  runOperatorSql: {
    when: ({ app }) => isExperimentalFeatureEnabled(app, "operator-tools"),
    definition: () => runOperatorSqlToolDefinition,
  },
  saveUserCustomization: {
    when: ({ app, listedTools }) =>
      isExperimentalFeatureEnabled(app, "user-customization") &&
      listedTools.userCustomization,
    definition: () =>
      agentOperationToolDefinition(saveUserCustomizationOperation),
  },
  joinThread: {
    when: ({ listedTools }) => listedTools.joinLeave,
    definition: () => agentOperationToolDefinition(joinThreadOperation),
  },
  leaveThread: {
    when: ({ listedTools }) => listedTools.joinLeave,
    definition: () => agentOperationToolDefinition(leaveThreadOperation),
  },
  listSpaces: always(agentOperationToolDefinition(listSpacesOperation)),
  createSpace: {
    when: ({ listedTools }) => listedTools.settings,
    definition: () => agentOperationToolDefinition(createSpaceOperation),
  },
  removeSpace: {
    when: ({ listedTools }) => listedTools.settings,
    definition: () => agentOperationToolDefinition(removeSpaceOperation),
  },
  updateSpace: {
    when: ({ listedTools }) => listedTools.settings,
    definition: () => agentOperationToolDefinition(updateSpaceOperation),
  },
  setConfiguration: {
    when: ({ listedTools }) => listedTools.settings,
    definition: () => setConfigurationToolDefinition,
  },
  updateThread: {
    when: ({ listedTools }) => listedTools.settings,
    definition: () => agentOperationToolDefinition(updateThreadOperation),
  },
  searchThreadEvents: always(searchThreadEventsToolDefinition),
  readThreadEvent: always(readThreadEventToolDefinition),
  createPreview: RUN_BUILT,
  viewImage: RUN_BUILT,
  imageGenerate: RUN_BUILT,
  localSendFiles: { runBuilt: true, name: "sendFiles" },
  loadAttachment: RUN_BUILT,
  publishImage: RUN_BUILT,
  unpublishImage: RUN_BUILT,
  createArtifact: RUN_BUILT,
  openArtifactPreview: RUN_BUILT,
  publishArtifact: RUN_BUILT,
  unpublishArtifact: RUN_BUILT,
  transcribeAudio: RUN_BUILT,
  startAgent: {
    when: hasChildAgents,
    definition: ({ lead }) =>
      lead ? leadStartAgentToolDefinition : startAgentToolDefinition,
  },
  stopAgent: {
    when: hasChildAgents,
    definition: () => stopAgentToolDefinition,
  },
  archiveAgent: {
    when: hasChildAgents,
    definition: () => archiveAgentToolDefinition,
  },
  listAgents: {
    definition: ({ app, platform }) =>
      listAgentsToolDefinition(
        app,
        platform === "slack" ? slackThreadSearchChannelFilter : undefined,
      ),
  },
  messageAgent: {
    definition: ({ lead }) =>
      lead ? leadMessageAgentToolDefinition : messageAgentToolDefinition,
  },
  react: {
    when: ({ lead }) => Boolean(lead),
    definition: () => reactToolDefinition,
  },
  [REPLY_TOOL_NAME]: {
    when: ({ listedTools }) => listedTools.reply,
    definition: ({ lead }) =>
      lead ? leadReplyToolDefinition : replyToolDefinition,
  },
  [REPORT_BLOCKED_TOOL_NAME]: {
    when: ({ listedTools }) => listedTools.reportBlocked !== "none",
    definition: () => reportBlockedToolDefinition(),
  },
  [NO_REPLY_TOOL_NAME]: {
    when: ({ listedTools }) => listedTools.noReply,
    definition: () => noReplyToolDefinition,
  },
  searchMcpTools: RUN_BUILT,
  callMcpTool: RUN_BUILT,
  slackCanvasRead: {
    when: slackOnly,
    definition: () => slackCanvasReadToolDefinition,
  },
  slackCanvasEdit: {
    when: slackOnly,
    definition: () => slackCanvasEditToolDefinition,
  },
  slackCanvasWrite: {
    when: slackOnly,
    definition: () => slackCanvasWriteToolDefinition,
  },
  slackThreadRead: {
    when: ({ app, platform }) =>
      platform === "slack" || Boolean(app.config.slack.botToken),
    definition: () => slackThreadReadToolDefinition,
  },
  slackChannelJoin: {
    when: slackOnly,
    definition: () => slackChannelJoinToolDefinition,
  },
  openCodeChannel: {
    when: (scope) =>
      slackOnly(scope) &&
      scope.listedTools.postsToLocation &&
      isExperimentalFeatureEnabled(scope.app, "code-channels"),
    definition: () => openCodeChannelToolDefinition,
  },
  closeCodeChannel: {
    when: (scope) =>
      slackOnly(scope) &&
      scope.listedTools.postsToLocation &&
      isExperimentalFeatureEnabled(scope.app, "code-channels"),
    definition: () => closeCodeChannelToolDefinition,
  },
  searchConversationMessages: {
    when: slackOnly,
    definition: () => searchThreadMessagesToolDefinition,
  },
  slackPublicSearch: {
    when: slackOnly,
    definition: () => slackPublicSearchToolDefinition,
  },
  userLookup: {
    when: slackOnly,
    definition: ({ app }) =>
      userLookupToolDefinition(userLookupIdentityProviders(app)),
  },
  slackListCreate: {
    when: slackOnly,
    definition: () => slackListCreateToolDefinition,
  },
  slackListAddItems: {
    when: slackOnly,
    definition: () => slackListAddItemsToolDefinition,
  },
  slackListGetItems: {
    when: slackOnly,
    definition: () => slackListGetItemsToolDefinition,
  },
  slackListUpdateItem: {
    when: slackOnly,
    definition: () => slackListUpdateItemToolDefinition,
  },
  slackCanvasCreate: RUN_BUILT,
  sendFiles: RUN_BUILT,
  slackChannelListMessages: {
    when: slackOnly,
    definition: () => slackChannelListMessagesToolDefinition,
  },
  addReaction: RUN_BUILT,
  askUserQuestion: {
    definition: ({ lead }) =>
      lead ? leadAskUserQuestionToolDefinition : askUserQuestionToolDefinition,
  },
  searchInboxItems: always(searchInboxItemsToolDefinition),
  updateInboxItem: always(updateInboxItemToolDefinition),
  getStats: always(agentOperationToolDefinition(getStatsOperation)),
  getCacheWarmingSavings: always(
    agentOperationToolDefinition(getCacheWarmingSavingsOperation),
  ),
  getCacheHealth: always(agentOperationToolDefinition(getCacheHealthOperation)),
  getThreadStats: always(agentOperationToolDefinition(getThreadStatsOperation)),
} satisfies Record<string, StaticToolEntry | RunBuiltToolEntry>;

type CoreToolSlotKey = keyof typeof CORE_TOOLS;

export type StaticToolName = {
  [K in CoreToolSlotKey]: (typeof CORE_TOOLS)[K] extends RunBuiltToolEntry
    ? never
    : K;
}[CoreToolSlotKey];

export type RunBuiltToolSlot = Exclude<CoreToolSlotKey, StaticToolName>;

export type CoreToolSlot =
  | { kind: "static"; name: StaticToolName }
  | { kind: "run_built"; slot: RunBuiltToolSlot; name: string };

function isRunBuilt(
  entry: StaticToolEntry | RunBuiltToolEntry,
): entry is RunBuiltToolEntry {
  return "runBuilt" in entry;
}

export const RUN_BUILT_TOOL_NAMES: readonly string[] = [
  ...new Set(
    Object.entries(CORE_TOOLS).flatMap(([slot, entry]) =>
      isRunBuilt(entry) ? [entry.name ?? slot] : [],
    ),
  ),
];

const CORE_TOOL_ENTRIES = Object.entries(CORE_TOOLS) as Array<
  [CoreToolSlotKey, StaticToolEntry | RunBuiltToolEntry]
>;

export function coreToolSlots(scope: ToolRegistryScope): CoreToolSlot[] {
  const slots: CoreToolSlot[] = [];
  for (const [key, entry] of CORE_TOOL_ENTRIES) {
    if (scope.lead && !leadAllowsTool(key)) continue;
    if (isRunBuilt(entry)) {
      slots.push({
        kind: "run_built",
        slot: key as RunBuiltToolSlot,
        name: entry.name ?? key,
      });
    } else if (!entry.when || entry.when(scope)) {
      slots.push({ kind: "static", name: key as StaticToolName });
    }
  }
  return slots;
}

function modelFacing(definition: StaticZodToolDefinition) {
  // ast-grep-ignore: tools-defined-in-tools-dir -- binds a definition from tools/; it defines no tool
  return zodTool(definition as StaticZodToolDefinition<ZodTypeAny, ZodTypeAny>);
}

export function staticToolDefinitions(
  app: Pick<
    AppContext,
    "config" | "plugins" | "slackUsers" | "sql" | "state" | "stores"
  >,
  key: ToolDefinitionsKey,
): ToolRegistry {
  const scope = {
    app,
    platform: key.platform,
    listedTools: LISTED_TURN_TOOLS,
  };
  const core: ToolRegistry = {};
  for (const [name, entry] of CORE_TOOL_ENTRIES) {
    if (isRunBuilt(entry) || (entry.when && !entry.when(scope))) continue;
    core[name] = modelFacing(entry.definition(scope));
  }
  return { ...core, ...getStaticPluginToolDefinitions(app) };
}
