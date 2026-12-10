/**
 * Static tool registry: the core tools in provider order, and the model-facing
 * definitions of the core and plugin tools, read with no run context.
 *
 * The registry decides which tools a Turn lists. Its gates read only the
 * platform, the listed Turn tools, and deployment config (experimental
 * features, the event catalog, workspace providers). `createTools` binds each
 * static definition to one run with the binder of the same name.
 *
 * Run-built entries keep their place in the provider order, but each run
 * builds them, because their definitions or presence depend on the run.
 * MCP tools, the `codemode` declarations and the `searchTools` sources are
 * also built by each run, outside `createTools`.
 */
import { activateAutomationVersionOperation } from "@/automations/operations/activate-automation-version";
import { deleteAutomationOperation } from "@/automations/operations/delete-automation";
import { searchAutomationsOperation } from "@/automations/operations/search-automations";
import { listAutomationVersionsOperation } from "@/automations/operations/list-automation-versions";
import { runAutomationNowOperation } from "@/automations/operations/run-automation-now";
import { updateSpaceOperation } from "@/spaces/operations/update-space";
import { agentOperationToolDefinition } from "@/chat/tools/operation";
import type { AppContext } from "@/app/context-types";
import { searchInboxItemsToolDefinition } from "@/inbox/tools/search";
import type { Platform } from "@sentry/junior-plugin-api";
import type { ZodTypeAny } from "zod";
import { REPORT_BLOCKED_TOOL_NAME } from "@/chat/child-agents/blocked-report";
import { listAutomationRunsToolDefinition } from "@/automations/tools/list-runs";
import {
  promptModeTurnTools,
  type TurnBehavior,
} from "@/conversations/kind-behavior";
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
import { slackConversationSearchChannelFilter } from "@/chat/slack/tool-support/conversation-search";
import { searchConversationMessagesToolDefinition } from "@/chat/slack/tools/conversation-message-search";
import { slackListAddItemsToolDefinition } from "@/chat/slack/tools/list/add-items";
import { slackListCreateToolDefinition } from "@/chat/slack/tools/list/create";
import { slackListGetItemsToolDefinition } from "@/chat/slack/tools/list/get-items";
import { slackListUpdateItemToolDefinition } from "@/chat/slack/tools/list/update-item";
import { slackPublicSearchToolDefinition } from "@/chat/slack/tools/public-search";
import { slackThreadReadToolDefinition } from "@/chat/slack/tools/thread-read";
import type { PromptMode } from "@/chat/system-prompt-rules";
import {
  type StaticZodToolDefinition,
  zodTool,
} from "@/chat/tool-support/zod-tool";
import { joinConversationToolDefinition } from "@/chat/tools/join-conversation";
import { leaveConversationToolDefinition } from "@/chat/tools/leave-conversation";
import { listSpacesToolDefinition } from "@/chat/tools/list-spaces";
import { moveConversationToSpaceToolDefinition } from "@/chat/tools/move-conversation-to-space";
import { setConversationSpaceRootToolDefinition } from "@/chat/tools/set-conversation-space-root";
import { setConfigurationToolDefinition } from "@/chat/tools/set-configuration";
import type { ToolRegistry } from "@/chat/tool-support/definition";
import { listedToolExposure } from "@/chat/tool-exposure";
import { listWatchesToolDefinition } from "@/chat/tools/list-watches";
import { runOperatorSqlToolDefinition } from "@/chat/tools/operator-sql";
import { readConversationEventToolDefinition } from "@/chat/tools/read-conversation-event";
import { updateInboxItemToolDefinition } from "@/inbox/tools/update";
import { askUserQuestionToolDefinition } from "@/inbox/tools/ask-user-question";
import { archiveAgentToolDefinition } from "@/chat/tools/runtime/archive-agent";
import { messageAgentToolDefinition } from "@/chat/tools/runtime/message-agent";
import { noReplyToolDefinition } from "@/chat/tools/runtime/no-reply";
import { replyToolDefinition } from "@/chat/tools/runtime/reply";
import { reportBlockedToolDefinition } from "@/chat/tools/runtime/report-blocked";
import { reportProgressToolDefinition } from "@/chat/tools/runtime/report-progress";
import { listAgentsToolDefinition } from "@/chat/tools/runtime/list-agents";
import { startAgentToolDefinition } from "@/chat/tools/runtime/start-agent";
import { stopAgentToolDefinition } from "@/chat/tools/runtime/stop-agent";
import { bashToolDefinition } from "@/chat/tools/sandbox/bash";
import { editFileToolDefinition } from "@/chat/tools/sandbox/edit-file";
import { readFileToolDefinition } from "@/chat/tools/sandbox/read-file";
import { writeFileToolDefinition } from "@/chat/tools/sandbox/write-file";
import { searchConversationEventsToolDefinition } from "@/chat/tools/search-conversation-events";
import { searchEventTypesToolDefinition } from "@/chat/tools/search-event-types";
import { stopWatchingResourcesToolDefinition } from "@/chat/tools/stop-watches";
import { systemTimeToolDefinition } from "@/chat/tools/system-time";
import { submitFeedbackToolDefinition } from "@/chat/tools/submit-feedback";
import { updateUserCustomizationToolDefinition } from "@/chat/tools/user-customization";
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

/** The platform and Prompt mode that a definitions snapshot is for. */
export interface ToolDefinitionsKey {
  platform: Platform;
  mode: PromptMode;
}

/**
 * What the registry gates and definitions read: the app, the platform, and
 * the listed Turn tools.
 */
export interface ToolRegistryScope {
  app: Pick<
    AppContext,
    "config" | "plugins" | "slackUsers" | "sql" | "state" | "stores"
  >;
  platform: Platform;
  listedTools: TurnBehavior["tools"];
}

interface StaticToolEntry {
  /** Whether the Turn has the tool. Omitted means always. */
  when?: (scope: ToolRegistryScope) => boolean;
  definition: (scope: ToolRegistryScope) => StaticZodToolDefinition;
}

interface RunBuiltToolEntry {
  runBuilt: true;
  /** The tool name, when it differs from the slot key. */
  name?: string;
}

const RUN_BUILT = { runBuilt: true } as const;

/** Narrow a Turn tool mode that a registry gate has already checked. */
export function enabledMode<T extends string>(mode: T | "none"): T {
  if (mode === "none") throw new Error("The Turn does not have this tool");
  return mode;
}

function always(definition: StaticZodToolDefinition): StaticToolEntry {
  return { definition: () => definition };
}

const slackOnly = ({ platform }: ToolRegistryScope) => platform === "slack";
const hasEvents = ({ app }: ToolRegistryScope) =>
  hasEventCatalogEntries(buildEventCatalog(app));
const hasChildAgents = ({ listedTools }: ToolRegistryScope) =>
  listedTools.agents === "children" ||
  listedTools.agents === "children_and_parent";

// Write tools exist when the deployment has a workspace provider, and their
// text names those providers.
function workspaceWriteTool(
  definition: (providers: [string, ...string[]]) => StaticZodToolDefinition,
): StaticToolEntry {
  return {
    when: ({ app }) => workspaceProviderNames(app) !== undefined,
    definition: ({ app }) => definition(workspaceProviderNames(app)!),
  };
}

// The order of the entries is the order of the tools in the provider
// request, which the provider caches. Moving an entry costs one cache write
// in each Conversation. `sendFiles` has a slot for each platform, so both
// keep the order that they had.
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
  updateUserCustomization: {
    when: ({ app, listedTools }) =>
      isExperimentalFeatureEnabled(app, "user-customization") &&
      listedTools.userCustomization,
    definition: () => updateUserCustomizationToolDefinition,
  },
  joinConversation: {
    when: ({ listedTools }) => listedTools.joinLeave,
    definition: () => joinConversationToolDefinition,
  },
  leaveConversation: {
    when: ({ listedTools }) => listedTools.joinLeave,
    definition: () => leaveConversationToolDefinition,
  },
  listSpaces: always(listSpacesToolDefinition),
  moveConversationToSpace: {
    when: ({ listedTools }) => listedTools.settings,
    definition: () => moveConversationToSpaceToolDefinition,
  },
  setConversationSpaceRoot: {
    when: ({ listedTools }) => listedTools.settings,
    definition: () => setConversationSpaceRootToolDefinition,
  },
  updateSpace: {
    when: ({ listedTools }) => listedTools.settings,
    definition: () => agentOperationToolDefinition(updateSpaceOperation),
  },
  setConfiguration: {
    when: ({ listedTools }) => listedTools.settings,
    definition: () => setConfigurationToolDefinition,
  },
  searchConversationEvents: always(searchConversationEventsToolDefinition),
  readConversationEvent: always(readConversationEventToolDefinition),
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
    definition: () => startAgentToolDefinition,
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
        platform === "slack" ? slackConversationSearchChannelFilter : undefined,
      ),
  },
  messageAgent: always(messageAgentToolDefinition),
  [REPLY_TOOL_NAME]: {
    when: ({ listedTools }) => listedTools.reply,
    definition: () => replyToolDefinition,
  },
  [REPORT_BLOCKED_TOOL_NAME]: {
    when: ({ listedTools }) => listedTools.reportBlocked !== "none",
    definition: ({ listedTools }) =>
      reportBlockedToolDefinition(enabledMode(listedTools.reportBlocked)),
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
    when: slackOnly,
    definition: () => slackThreadReadToolDefinition,
  },
  slackChannelJoin: {
    when: slackOnly,
    definition: () => slackChannelJoinToolDefinition,
  },
  searchConversationMessages: {
    when: slackOnly,
    definition: () => searchConversationMessagesToolDefinition,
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
  askUserQuestion: always(askUserQuestionToolDefinition),
  searchInboxItems: always(searchInboxItemsToolDefinition),
  updateInboxItem: always(updateInboxItemToolDefinition),
} satisfies Record<string, StaticToolEntry | RunBuiltToolEntry>;

type CoreToolSlotKey = keyof typeof CORE_TOOLS;

/** Names of the core tools that the registry defines. */
export type StaticToolName = {
  [K in CoreToolSlotKey]: (typeof CORE_TOOLS)[K] extends RunBuiltToolEntry
    ? never
    : K;
}[CoreToolSlotKey];

/** Slots of the core tools that each run builds. */
export type RunBuiltToolSlot = Exclude<CoreToolSlotKey, StaticToolName>;

/** One core tool slot of a Turn, in provider order. */
export type CoreToolSlot =
  | { kind: "static"; name: StaticToolName }
  | { kind: "run_built"; slot: RunBuiltToolSlot; name: string };

function isRunBuilt(
  entry: StaticToolEntry | RunBuiltToolEntry,
): entry is RunBuiltToolEntry {
  return "runBuilt" in entry;
}

/** Names of the core tools that each run builds. They are not in the registry. */
export const RUN_BUILT_TOOL_NAMES: readonly string[] = [
  ...new Set(
    Object.entries(CORE_TOOLS).flatMap(([slot, entry]) =>
      isRunBuilt(entry) ? [entry.name ?? slot] : [],
    ),
  ),
];

// A Turn with an `only` list lists only those core tools, and no run-built
// tool.
function coreToolEntries(scope: ToolRegistryScope) {
  const { only } = scope.listedTools;
  return (
    Object.entries(CORE_TOOLS) as Array<
      [CoreToolSlotKey, StaticToolEntry | RunBuiltToolEntry]
    >
  ).filter(
    ([key, entry]) => !only || (!isRunBuilt(entry) && only.includes(key)),
  );
}

/**
 * Return the core tool slots of a Turn in provider order: each static tool
 * that the registry gates allow, and each run-built slot, which the run
 * fills or leaves empty.
 */
export function coreToolSlots(scope: ToolRegistryScope): CoreToolSlot[] {
  const slots: CoreToolSlot[] = [];
  for (const [key, entry] of coreToolEntries(scope)) {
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
  // `zodTool` accepts a definition with or without an output schema; the
  // overloads only split them for the type of `execute`.
  // ast-grep-ignore: tools-defined-in-tools-dir -- binds a definition from tools/; it defines no tool
  return zodTool(definition as StaticZodToolDefinition<ZodTypeAny, ZodTypeAny>);
}

/**
 * Return the static tool definitions of this deployment for one platform
 * and Prompt mode, with no run context: core and plugin tools, keyed by tool
 * name, in provider order. Run-built tools are not in it.
 */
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
    listedTools: promptModeTurnTools(key.mode),
  };
  const core: ToolRegistry = {};
  for (const [name, entry] of coreToolEntries(scope)) {
    if (isRunBuilt(entry) || (entry.when && !entry.when(scope))) continue;
    core[name] = listedToolExposure(
      scope.listedTools,
      name,
      modelFacing(entry.definition(scope)),
    );
  }
  return scope.listedTools.only
    ? core
    : { ...core, ...getStaticPluginToolDefinitions(app) };
}
