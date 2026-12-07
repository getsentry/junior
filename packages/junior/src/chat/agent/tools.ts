/**
 * Run tool wiring.
 *
 * Builds everything the agent can act through for one run slice: the sandbox
 * access, MCP and plugin auth orchestration, credential-subject-owned MCP
 * provider
 * restoration, and the Pi-facing tool surfaces (main-agent tools plus runtime
 * control tools). Auth pauses raised while restoring providers are thrown
 * here so the run parks before prompting.
 */
import { watchCreatorFor } from "@/chat/events/watch-creator";
import type { AppContext } from "@/app/context-types";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import {
  promptModeTurnTools,
  type AgentTools,
  type TurnBehavior,
} from "@/chat/conversations/kind-behavior";
import type {
  ParentMessageSource,
  Destination,
  EventAutomationSource,
  PluginDispatchSource,
  EventSource,
  ScheduledAutomationSource,
  SlackLocation,
} from "@sentry/junior-plugin-api";
import type { FileUpload } from "chat";
import { createUserTokenStore } from "@/chat/capabilities/factory";
import {
  createAgentSandbox,
  createPluginToolSandbox,
  type AgentSandbox,
} from "@/chat/agent/sandbox";
import { SkillSandbox } from "@/chat/sandbox/skill-sandbox";
import type { SkillMetadata } from "@/chat/skills";
import {
  createPluginHookRunner,
  type PluginHookRunner,
} from "@/chat/plugins/hooks/runner";
import { McpToolManager } from "@/chat/mcp/tool-manager";
import {
  getMcpAwareTelemetryMessage,
  getMcpProviderErrorAttributes,
  McpServiceAccountRequiredError,
} from "@/chat/mcp/errors";
import { createTools, createToolState } from "@/chat/tool-support/create-tools";
import type { AnyToolDefinition } from "@/chat/tool-support/definition";
import type { DisabledToolPromptContext } from "@/chat/prompt";
import type { ToolRuntimeContext } from "@/chat/tool-support/types";
import type { ToolExecutionReport } from "@/chat/tool-support/tool-execution-report";
import {
  toActiveMcpCatalogSummaries,
  type ActiveMcpCatalogSummary,
} from "@/chat/tool-support/skill/mcp-tool-summary";
import { createPiAgentTools } from "@/chat/tool-support/pi-tool-adapter";
import {
  planToolExposure,
  type PlannedToolExposure,
} from "@/chat/tool-exposure";
import { renderScriptTools } from "@/chat/codemode/script-tools";
import type { SandboxRef } from "@/chat/sandbox/ref";
import { getWorkspace } from "@/chat/workspaces/store";
import { readAncestorAndDescendantIds } from "@/chat/conversations/sql/conversation-tree";
import { createArtifactSync } from "@/chat/artifacts/sync";
import type { RepositoryInstructions } from "@/chat/repository-instructions";
import { turnRequestText, type PromptHookContext } from "@/chat/agent/prompt";
import { createMcpAuthOrchestration } from "@/chat/services/mcp-auth-orchestration";
import { createPluginAuthOrchestration } from "@/chat/services/plugin-auth-orchestration";
import {
  createPluginEgress,
  pluginEgressAuthSignal,
} from "@/chat/egress/plugin";
import type { PiMessage } from "@/core/model/pi-messages";
import type { LogContext } from "@/chat/logging";
import { logWarn } from "@/chat/logging";
import type { ConversationPrivacy } from "@/chat/conversation-privacy";
import type { OAuthAuthorization } from "@/chat/oauth-authorization";
import type { Actor } from "@/chat/actor";
import type { AuthorizationPauseError } from "@/chat/services/auth-pause";
import type { AgentTurnSurface } from "@/chat/task-execution/checkpoint";
import {
  isAgentRunFeatureDisabled,
  toolInvocationDestination,
  type AgentDurability,
  type AgentEvent,
  type AgentRun,
  type AgentRunState,
} from "@/chat/agent/types";
import { loadableSkills, recordLoadedSkill } from "@/chat/agent/skills";
import type { ResumeState } from "@/chat/agent/resume";
import {
  credentialAuditAttributes,
  credentialAuditSource,
} from "@/chat/credentials/audit";
import { credentialUserSubjectId } from "@/chat/credentials/context";
import { completeObject } from "@/chat/core-model";
import { createGuardianActionReviewer } from "@/chat/guardian/reviewer";
import { createAgentGuardian } from "@/chat/guardian/agent/guardian";
import { createCurrentGuardian } from "@/chat/guardian/current";
import type { GuardianBatch } from "@/chat/guardian/gate";
import type { Guardian } from "@/chat/guardian/guardian";
import { isExperimentalFeatureEnabled } from "@/chat/experimental";
import { createToolActionReview } from "@/chat/guardian/gate";
import { buildToolActionEvidence } from "@/chat/guardian/evidence";
import { restoreToolActionRejections } from "@/chat/guardian/history";
import { guardianPluginFacts } from "@/chat/guardian/policy";
import { recordGuardianActionReviewed } from "@/chat/conversations/projection";
import { readActorIdentity } from "@/chat/plugins/viewer";
import { renewPreviewOrigins } from "@/personal-tokens/preview-origins";
import { readRootConversation } from "@/chat/child-agents/root-conversation";
import { explainMissingToolResults } from "@/chat/tool-support/missing-tool-result";
import type { ToolResultMessage } from "@earendil-works/pi-ai";

interface RunSandboxArgs {
  app: AppContext;
  availableSkills: SkillMetadata[];
  configurationValues: Record<string, unknown>;
  currentActor?: Actor | undefined;
  /** Live projection of the run's committed instruction-authority actors so far. */
  currentActors?: () => Actor[];
  durability: Pick<AgentDurability, "onSandboxRefChanged">;
  onSandboxRefChanged: (sandboxRef: SandboxRef) => void;
  run: AgentRun;
  skillSandbox: SkillSandbox;
  spanContext: LogContext;
  /** Replace a session near the provider's cap before any work. */
  rotateOldSession: boolean;
  state: Pick<AgentRunState, "sandboxRef">;
}

/** The run's sandbox handle and the plugin hooks that prepare it. */
export interface RunSandbox {
  agentSandbox: AgentSandbox;
  pluginHooks: PluginHookRunner;
}

/** Create the run's sandbox handle without acquiring a sandbox. */
export async function createRunSandbox(
  args: RunSandboxArgs,
): Promise<RunSandbox> {
  const pluginHooks = createPluginHookRunner(args.app, {
    actor: args.currentActor,
    actors: args.currentActors,
    toolRun: {
      conversationId: args.run.conversationId,
      models: args.app.config.bot,
      turnId: args.run.turnId,
      // Read at tool time, after `agentSandbox` below exists.
      sandbox: () => ({
        workspace: agentSandbox.workspace,
        workspaceId: () => agentSandbox.sandboxRef()?.workspaceId,
      }),
    },
  });
  const sqlExecutor = args.app.sql;
  const workspace = args.state.sandboxRef?.workspaceId
    ? await getWorkspace(
        args.app,
        sqlExecutor.db(),
        args.state.sandboxRef.workspaceId,
      )
    : undefined;
  const attachmentStorage = args.run.environment?.attachmentStorage;
  const agentSandbox = createAgentSandbox(args.app, {
    sandboxRef: args.state.sandboxRef,
    rotateOldSession: args.rotateOldSession,
    workspace,
    skills: args.availableSkills,
    traceContext: args.spanContext,
    tracePropagation: args.run.environment?.sandboxTracePropagation,
    egressSignals: args.run.environment?.sandboxEgressSignals,
    conversationId: args.run.conversationId,
    credentialEgress: args.run.credentialContext,
    credentialAuditSource: credentialAuditSource(args.run.source),
    artifacts: attachmentStorage
      ? createArtifactSync({
          conversationId: args.run.conversationId,
          db: args.app.sql,
          storage: attachmentStorage,
        })
      : undefined,
    locationConfiguration: args.run.environment?.locationConfiguration,
    prepareSandbox: async (sandbox) => {
      const actor = args.currentActor;
      if (actor) {
        await renewPreviewOrigins(
          args.app,
          sandbox,
          async () => (await readActorIdentity(args.app, actor))?.user,
        );
      }
      await pluginHooks.prepareSandbox(sandbox);
    },
    prepareWorkspace: async (sandbox, recipe, signal) =>
      await pluginHooks.prepareWorkspace(sandbox, recipe.repos, signal),
    onSandboxRefChanged: args.onSandboxRefChanged,
    persistSandboxRef: args.durability.onSandboxRefChanged,
  });
  return { agentSandbox, pluginHooks };
}

/** Build the context that plugin prompt hooks read, before tool wiring exists. */
export function createPromptHookContext(args: {
  actor?: Actor | undefined;
  app: AppContext;
  run: AgentRun;
}): PromptHookContext {
  const actor = args.actor;
  return {
    app: args.app,
    conversationId: args.run.conversationId,
    ...(args.run.location ? { locationId: args.run.location.id } : undefined),
    ...resolveToolRuntimeRoute({ actor, run: args.run }),
    ...(actor
      ? {
          resolveActorIdentity: async () =>
            await readActorIdentity(args.app, actor),
        }
      : undefined),
    userText: turnRequestText(args.run),
  };
}

interface ToolWiringArgs {
  abortAgent: () => void;
  app: AppContext;
  behavior: TurnBehavior;
  currentActor?: Actor | undefined;
  /** Live Pi transcript used to give Guardian bounded action context. */
  currentAgentMessages: () => PiMessage[];
  /** Durable transcript for this turn only, used to restore rejection state. */
  currentTurnMessages: readonly PiMessage[];
  /** Live same-actor instructions that authorize the pending action. */
  currentUserIntent: () => string;
  availableSkills: SkillMetadata[];
  configurationValues: Record<string, unknown>;
  connectedMcpProviders: Set<string>;
  conversationPrivacy?: ConversationPrivacy | undefined;
  spaceId?: string | undefined;
  durability: AgentDurability;
  /** From `loadForkPromptLocation`. */
  forkPromptLocation?: SlackLocation | undefined;
  authorization?: OAuthAuthorization | undefined;
  generatedFiles: FileUpload[];
  invokedSkillNames: readonly string[];
  /** Manual-only skills that `loadSkill` loaded earlier in the Conversation. */
  conversationSkillNames: readonly string[];
  onEvent?: ((event: AgentEvent) => void | Promise<void>) | undefined;
  onFatalToolError(error: Error): void;
  preAgentPromptMessages: () => PiMessage[];
  recordConnectedMcpProvider: (provider: string) => Promise<void>;
  resume: ResumeState;
  run: AgentRun;
  /** Sandbox from `createRunSandbox`. Tool wiring takes over closing it. */
  sandbox: RunSandbox;
  skillSandbox: SkillSandbox;
  spanContext: LogContext;
  state: AgentRunState;
  supportsImageInput: () => boolean;
  surface: AgentTurnSurface;
  toolCalls: string[];
  userInput: string;
}

/**
 * The Guardian that reviews tool actions. The `guardian-agent` experimental
 * feature selects the agent Guardian. The current Guardian is the default.
 */
export function selectedGuardian(
  app: AppContext,
  agentGuardian: boolean,
): (batch: GuardianBatch) => Guardian {
  const options = {
    completeObject,
    destinationFacts: guardianPluginFacts(
      app.catalog.getProviders().map(({ manifest }) => manifest),
    ),
    modelId: app.config.bot.guardianModelId,
  };
  if (agentGuardian) {
    return (batch) => createAgentGuardian(app, options, batch);
  }
  const reviewer = createGuardianActionReviewer(app, options);
  return (batch) => createCurrentGuardian(reviewer, batch);
}

type ToolRuntimeRoute =
  | Pick<
      Extract<ToolRuntimeContext, { source: { kind: "slack" } }>,
      "actor" | "destination" | "source" | "slackActionToken"
    >
  | Pick<
      Extract<ToolRuntimeContext, { source: { kind: "local" } }>,
      "actor" | "destination" | "source"
    >
  | Pick<
      Extract<ToolRuntimeContext, { source: { kind: "web" } }>,
      "actor" | "destination" | "source"
    >
  | {
      actor?: Actor | undefined;
      destination: Destination;
      source:
        | ParentMessageSource
        | EventAutomationSource
        | PluginDispatchSource
        | EventSource
        | ScheduledAutomationSource;
    };

/** Resolve provider-specific tool routing without changing turn delivery. */
export function resolveToolRuntimeRoute(args: {
  actor?: Actor | undefined;
  run: Pick<
    AgentRun,
    "destination" | "source" | "slackActionToken" | "toolChannelId"
  >;
}): ToolRuntimeRoute {
  const destination = toolInvocationDestination(args.run);
  switch (args.run.source.kind) {
    case "slack": {
      if (destination.platform !== "slack") {
        throw new TypeError("Slack tool runtime requires a Slack destination");
      }
      return {
        destination,
        actor: args.actor?.platform === "slack" ? args.actor : undefined,
        source: args.run.source,
        slackActionToken: args.run.slackActionToken,
      };
    }
    case "local": {
      if (destination.platform !== "local") {
        throw new TypeError("Local tool runtime requires a local destination");
      }
      return {
        destination,
        actor: args.actor?.platform === "local" ? args.actor : undefined,
        source: args.run.source,
      };
    }
    case "web":
      return {
        destination,
        actor: args.actor?.platform === "web" ? args.actor : undefined,
        source: args.run.source,
      };
    case "event":
    case "scheduled_automation":
    case "event_automation":
    case "plugin_dispatch":
    case "parent_message":
      return {
        destination,
        actor: args.actor,
        source: args.run.source,
      };
  }
}

export interface ToolWiring {
  activeMcpCatalogs: ActiveMcpCatalogSummary[];
  agentTools: AgentTool[];
  getPendingAuthPause: () => AuthorizationPauseError | undefined;
  mcpToolManager: McpToolManager;
  pluginHooks: PluginHookRunner;
  /** Project core-owned review state into one durable Pi tool result. */
  projectActionReviewResult<
    TResult extends { details?: unknown; isError?: boolean },
  >(
    toolCallId: string,
    result: TResult,
  ): TResult;
  getSandboxRef: () => SandboxRef | undefined;
  /** Resolve the AGENTS.md bundle selected by the sandbox workspace. */
  captureRepositoryInstructions: () => Promise<
    RepositoryInstructions | undefined
  >;
  close(): Promise<void>;
  /** Tools this Turn cannot run. They stay in the tool list. */
  disabledTools: ToolPlan["disabledTools"];
  /**
   * Name the next call in each result of a step that called a tool outside
   * the model tool list. Undefined when no result changed.
   */
  explainMissingToolResults(
    messages: readonly PiMessage[],
    toolResults: readonly ToolResultMessage[],
  ): PiMessage[] | undefined;
  /** The tools that a Code Mode script can call, for `<script-tools>`. */
  scriptTools: string;
  toolGuidance: ToolPlan["toolGuidance"];
  toolRuntimeContext: ToolRuntimeContext;
}

/** Who may call each of a Turn's tools, and what the prompt says about them. */
export interface ToolPlan extends PlannedToolExposure {
  /** Tools this Turn cannot run. They stay in the tool list. */
  disabledTools: DisabledToolPromptContext[];
  /** The prompt guidance of each direct tool, for `<tool-guidance>`. */
  toolGuidance: Array<{
    name: string;
    promptGuidelines: AnyToolDefinition["promptGuidelines"];
    promptSnippet: AnyToolDefinition["promptSnippet"];
  }>;
}

/** Plans a Turn's tools: their exposure, the disabled ones, and guidance. */
export function planTools(tools: Record<string, AnyToolDefinition>): ToolPlan {
  const planned = planToolExposure(tools);
  return {
    ...planned,
    disabledTools: Object.entries(tools).flatMap(([name, definition]) =>
      definition.disabledReason
        ? [{ name, reason: definition.disabledReason }]
        : [],
    ),
    toolGuidance: Object.entries(planned.directTools).map(
      ([name, definition]) => ({
        name,
        promptGuidelines: definition.promptGuidelines,
        promptSnippet: definition.promptSnippet,
      }),
    ),
  };
}

/** Wire sandbox tools, auth orchestration, MCP restoration, and Pi tool surfaces for one slice. */
export async function wireAgentTools(
  args: ToolWiringArgs,
): Promise<ToolWiring> {
  const runSource = args.run.source;
  const auditSource = credentialAuditSource(runSource);
  const credentialUserId = args.run.credentialContext
    ? credentialUserSubjectId(args.run.credentialContext)
    : undefined;
  const userTokenStore = createUserTokenStore(args.app);
  const { agentSandbox, pluginHooks } = args.sandbox;

  const slackDestination =
    args.run.destination.platform === "slack"
      ? args.run.destination
      : undefined;
  const slackChannelId = slackDestination?.channelId;

  const mcpAuth = createMcpAuthOrchestration(args.app, {
    abortAgent: args.abortAgent,
    conversationId: args.run.conversationId,
    sessionId: args.run.turnId,
    actorId: credentialUserId,
    channelId: slackChannelId,
    destination: args.run.destination,
    source: runSource,
    threadTs:
      args.run.source.kind === "slack" ? args.run.source.threadTs : undefined,
    toolChannelId: args.run.toolChannelId,
    userMessage: args.userInput,
    pendingAuth: args.state.pendingAuth,
    getConfiguration: () => args.configurationValues,
    recordPendingAuth: args.durability.recordPendingAuth,
    interactiveAuthEnabled: !isAgentRunFeatureDisabled(
      args.run.disabledFeatures,
      "interactive-auth",
    ),
    authorization: args.authorization,
  });
  const pluginAuth = createPluginAuthOrchestration(args.app, {
    abortAgent: args.abortAgent,
    conversationId: args.run.conversationId,
    sessionId: args.run.turnId,
    actorId: credentialUserId,
    actor: args.currentActor,
    channelId: slackChannelId,
    destination: args.run.destination,
    source: runSource,
    threadTs:
      args.run.source.kind === "slack" ? args.run.source.threadTs : undefined,
    userMessage: args.userInput,
    pendingAuth: args.state.pendingAuth,
    recordPendingAuth: args.durability.recordPendingAuth,
    interactiveAuthEnabled: !isAgentRunFeatureDisabled(
      args.run.disabledFeatures,
      "interactive-auth",
    ),
    userTokenStore,
    authorization: args.authorization,
  });

  const { app } = args;
  const db = app.sql.db();
  const agentGuardian = isExperimentalFeatureEnabled(app, "guardian-agent");
  const mcpToolManager = new McpToolManager(
    app,
    app.catalog.getMcpProviders(),
    {
      registrations: app.plugins,
      auditAttributes: credentialAuditAttributes(auditSource),
      authProviderFactory: mcpAuth.authProviderFactory,
      serviceAccountProviderFactory: mcpAuth.serviceAccountProviderFactory,
      onAuthorizationRequired: (provider, _error, context) =>
        mcpAuth.onAuthorizationRequired(provider, context),
      beforeToolCall: async (input) =>
        await pluginHooks.beforeMcpTool({
          ...input,
          conversationId: args.run.conversationId,
        }),
      onToolSuccess: async (input) => {
        return await pluginHooks.afterMcpTool({
          ...input,
          conversationId: args.run.conversationId,
        });
      },
    },
  );
  const getPendingAuthPause = () =>
    pluginAuth.getPendingPause() ?? mcpAuth.getPendingPause();

  const commonToolRuntimeContext = {
    app: args.app,
    conversationId: args.run.conversationId,
    watchCreator: watchCreatorFor({
      actor: args.currentActor,
      provenance: args.run.instruction.provenance,
      watch: args.run.instruction.watch,
    }),
    turnId: args.run.turnId,
    ...(args.run.parentConversationId
      ? { parentConversationId: args.run.parentConversationId }
      : undefined),
    ...(args.run.location
      ? {
          location: args.run.location,
          locationId: args.run.location.id,
        }
      : undefined),
    conversationPrivacy: args.conversationPrivacy,
    spaceId: args.spaceId,
    forkPromptLocation: args.forkPromptLocation,
    userText: args.userInput,
    configuration: args.configurationValues,
    locationConfiguration: args.run.environment?.locationConfiguration,
    egress: createPluginEgress(args.app, {
      credentialAuditSource: auditSource,
      credentialContext: args.run.credentialContext,
      pluginAuth: {
        async handleAuthRequired(signal) {
          await pluginAuth.maybeHandleAuthSignal(
            pluginEgressAuthSignal(signal),
          );
        },
      },
    }),
    mcpToolManager,
    workspace: agentSandbox.workspace,
    supportsImageInput: args.supportsImageInput,
    surface: args.surface,
    ...(args.run.actorIsApp ? { actorIsApp: true } : undefined),
    ...(args.currentActor
      ? {
          resolveActorIdentity: async () =>
            await readActorIdentity(args.app, args.currentActor!),
        }
      : undefined),
    ...bindTurnTools(
      args.run,
      args.behavior,
      args.app.config.bot.maxAgentDepth,
    ),
  };
  const toolRoute = resolveToolRuntimeRoute({
    actor: args.currentActor,
    run: args.run,
  });
  const toolRuntimeContext = {
    ...commonToolRuntimeContext,
    ...toolRoute,
    attachmentStorage: args.run.environment?.attachmentStorage,
    conversationWorkQueue: args.run.environment?.conversationWorkQueue,
    workspaces: {
      activeWorkspaceId: () => agentSandbox.sandboxRef()?.workspaceId,
      switch: agentSandbox.switchWorkspace,
    },
  } satisfies ToolRuntimeContext;
  const agentWatch = agentGuardian ? args.run.instruction.watch : undefined;
  const actionReview = createToolActionReview({
    context: {
      app: args.app,
      actor: args.currentActor,
      conversationId: args.run.conversationId,
      conversationIds: async () =>
        await readAncestorAndDescendantIds(db, args.run.conversationId),
      plugins: { registrations: app.plugins, catalog: app.catalog },
      credentialContext: args.run.credentialContext,
      destination: toolRoute.destination,
      lead: args.behavior.promptMode === "lead",
      source: runSource,
      userIntent: args.currentUserIntent,
      evidence: () => buildToolActionEvidence(args.currentAgentMessages()),
      // The Run's Conversation labels each message with its real author, so
      // the requester's earlier messages can authorize. The requester is the
      // Actor of the Run's instructions, or nothing when an agent writes
      // them. An event Turn keeps only the unlabeled evidence, unless its
      // instructions have their own provenance, or, for the agent Guardian,
      // its Watch has a creator. Read for each action.
      ...(args.run.instruction.provenance ||
      (args.currentActor && args.currentActor.platform !== "system") ||
      agentWatch
        ? {
            rootConversation: async () =>
              await readRootConversation(args.app, {
                actor: args.run.instruction.provenance
                  ? args.run.instruction.provenance.actor
                  : args.currentActor?.platform !== "system"
                    ? args.currentActor
                    : // A brief that set the Watch is its creator's
                      // instruction, so the read labels it as one.
                      agentWatch?.creator.brief
                      ? undefined
                      : agentWatch?.creator.actor,
                conversationId: args.run.conversationId,
              }),
          }
        : undefined),
      ...(agentWatch ? { watch: agentWatch } : undefined),
      // Only the agent Guardian reviews shell commands and Watches.
      ...(agentGuardian
        ? {
            agentReviews: true,
            workspaceRepos: async () => {
              const id = agentSandbox.sandboxRef()?.workspaceId;
              return id
                ? ((await getWorkspace(args.app, db, id))?.repos ?? [])
                : [];
            },
          }
        : undefined),
    },
    onDecision: ({ toolCallId, toolName, decision }) =>
      recordGuardianActionReviewed(args.app, {
        conversationId: args.run.conversationId,
        turnId: args.run.turnId,
        toolCallId,
        toolName,
        costUsd: decision.costUsd,
        decision: decision.decision,
        rule: decision.rule,
        reason: decision.reason,
      }),
    onFatal: args.onFatalToolError,
    priorRejections: restoreToolActionRejections(args.currentTurnMessages),
    guardian: selectedGuardian(args.app, agentGuardian),
  });
  const skills = loadableSkills(args.availableSkills, [
    ...args.invokedSkillNames,
    ...args.conversationSkillNames,
  ]);
  const tools = createTools(
    skills,
    {
      writeGeneratedFiles: async (files) => {
        const refs = await agentSandbox.writeGeneratedFiles(files);
        args.generatedFiles.push(...files);
        return refs;
      },
      toolOverrides: args.run.environment?.toolOverrides,
      onSkillLoaded: async (loadedSkill) => {
        const resolvedSkill = await args.skillSandbox.loadSkill(
          args.app,
          loadedSkill.name,
        );
        await recordLoadedSkill(
          args.app,
          args.run.conversationId,
          resolvedSkill ?? loadedSkill,
        );
      },
    },
    toolRuntimeContext,
    {
      automationSkills: args.availableSkills,
      pluginSandbox: createPluginToolSandbox(agentSandbox, {
        handleAuthSignal: pluginAuth.maybeHandleAuthSignal,
      }),
      toolState: createToolState(),
    },
  );

  const plannedToolExposure = planTools(tools);
  const { disabledTools, toolGuidance } = plannedToolExposure;

  // If a prior turn left an MCP provider pending user authorization, skip
  // eager restoration of that provider here. Without this guard, a later
  // unrelated turn in the same conversation can try to activate the
  // still-unauthenticated provider, throw McpAuthorizationPauseError, and
  // abort before the agent sees the user's request.
  //
  // Skipping only suppresses the eager-restore path. The agent can still
  // trigger the auth flow intentionally through searchMcpTools
  // when the user's request genuinely requires that provider.
  const pendingMcpProvider =
    args.state.pendingAuth?.kind === "mcp"
      ? args.state.pendingAuth.provider
      : undefined;

  // Conversation history records prior capability use, not authority for the
  // current turn. Restore only providers this credential subject connected.
  // Shared Pi history mixes people and must not grant provider authority.
  // Intentional use still connects on demand through searchMcpTools under the
  // current credential subject. A Turn with an `only` list has no MCP tools.
  if (credentialUserId && !toolRuntimeContext.listedTools?.only) {
    for (const provider of args.connectedMcpProviders) {
      if (provider === pendingMcpProvider) {
        continue; // awaiting user authorization — skip to avoid aborting unrelated turns
      }
      try {
        // oxlint-disable-next-line no-await-in-loop -- Stop at the first provider that needs sign-in.
        if (await mcpToolManager.activateProvider(provider)) {
          // oxlint-disable-next-line no-await-in-loop -- Stop at the first provider that needs sign-in.
          await args.recordConnectedMcpProvider(provider);
        }
      } catch (error) {
        // An Admin disconnected a required service account since the last
        // turn. Leave the provider off; searchMcpTools reports why on use.
        if (!(error instanceof McpServiceAccountRequiredError)) {
          throw error;
        }
      }
      if (mcpAuth.getPendingPause()) {
        args.resume.captureHistoryBeforePrompt(args.preAgentPromptMessages());
        throw mcpAuth.getPendingPause()!;
      }
    }
  }

  const activeMcpCatalogs = toActiveMcpCatalogSummaries(
    mcpToolManager.getActiveToolCatalog(),
  );
  const emitEvent = args.onEvent;
  const onToolCall = async (
    toolCallId: string,
    toolName: string,
    params: Record<string, unknown>,
  ) => {
    args.toolCalls.push(toolName);
    try {
      await emitEvent?.({
        type: "tool_started",
        params,
        toolCallId,
        toolName,
      });
    } catch (error) {
      logWarn("tool.invocation.observer.failed", {
        "gen_ai.tool.name": toolName,
        "exception.message":
          error instanceof Error ? error.message : String(error),
      });
    }
  };
  const onStatus = emitEvent
    ? async (status: { text: string }) => {
        await emitEvent({ type: "status", text: status.text });
      }
    : undefined;
  const onToolResult = emitEvent
    ? async (report: ToolExecutionReport) => {
        await emitEvent({ type: "tool_finished", report });
      }
    : undefined;
  const agentTools = createPiAgentTools(args.app, tools, args.skillSandbox, {
    spanContext: args.spanContext,
    searchToolsRerank: {
      cost: {
        conversationId: args.run.conversationId,
        turnId: args.run.turnId,
      },
      modelId: args.app.config.bot.fastModelId,
    },
    onStatus,
    sandboxTools: agentSandbox.tools,
    pluginAuthOrchestration: pluginAuth,
    onToolCall,
    agentHooks: pluginHooks,
    conversationPrivacy: args.conversationPrivacy,
    onToolResult,
    actionReview,
    codeMode: {
      countToolCall: args.resume.countToolCall,
      maxToolCallsPerTurn: args.app.config.bot.maxToolCallsPerTurn,
      workspace: agentSandbox.workspace,
    },
  });
  const missingToolRoutes = {
    catalogTools: plannedToolExposure.catalogTools,
    modelToolNames: new Set(agentTools.map((tool) => tool.name)),
    scriptTools: plannedToolExposure.scriptTools,
  };
  // Keep Pi's native tool schema static for the whole turn. Ideally this
  // would use provider-native tool loading/search APIs, but Pi's generic
  // AgentTool surface cannot yet express OpenAI/Anthropic deferred MCP tools.
  // Until it can, MCP tools are searched/disclosed as data and executed
  // through callMcpTool so provider cache/session affinity never sees a
  // mid-run native tool-list mutation.

  return {
    activeMcpCatalogs,
    agentTools,
    getPendingAuthPause,
    mcpToolManager,
    pluginHooks,
    projectActionReviewResult(toolCallId, result) {
      return actionReview.projectToolResult(toolCallId, result);
    },
    getSandboxRef: agentSandbox.sandboxRef,
    captureRepositoryInstructions: agentSandbox.captureRepositoryInstructions,
    async close() {
      agentSandbox.close();
      try {
        await mcpToolManager.close();
      } catch (closeError) {
        logWarn("mcp.tool_manager.close.failed", {
          ...getMcpProviderErrorAttributes(closeError),
          "exception.message": getMcpAwareTelemetryMessage(
            closeError,
            args.conversationPrivacy,
          ),
        });
      }
    },
    disabledTools,
    explainMissingToolResults: (messages, toolResults) =>
      explainMissingToolResults(messages, toolResults, missingToolRoutes),
    scriptTools: renderScriptTools(plannedToolExposure.scriptTools),
    toolGuidance,
    toolRuntimeContext,
  };
}

/**
 * Bind the tools that one Turn lists and the tools that it can use. Every
 * Turn of a Prompt mode lists the same tools, so a Conversation keeps one
 * tool list. `createTools` disables each listed tool that the Turn cannot
 * use.
 */
export function bindTurnTools(
  run: AgentRun,
  behavior: TurnBehavior,
  maxAgentDepth: number,
): Pick<
  ToolRuntimeContext,
  "listedTools" | "messageAgent" | "spawnAgent" | "turnTools"
> {
  // An Automation with no outcomes posts nothing, so its run cannot reply. A
  // dispatch record from before #1788 has no outcomes and sends to its
  // Destination.
  // TODO(dcramer): Remove the `undefined` case and the same check in
  // `finishedRunReply` when automation dispatches require `outcomes`.
  // Automations have stored outcomes since #1788, and older dispatch records
  // have passed the 7-day state TTL.
  // The listed tools come from the Prompt mode only. A run with no outcomes
  // still lists `reply`, like every other Turn of its Conversation, and
  // cannot call it.
  const listedTools = promptModeTurnTools(behavior.promptMode);
  return {
    turnTools:
      run.dispatch?.outcomes?.length === 0
        ? { ...behavior.tools, reply: false }
        : behavior.tools,
    listedTools,
    ...bindAgentTools(run, listedTools.agents, maxAgentDepth),
  };
}

/**
 * Whether a Turn with these agent tools can start child agents. The rule
 * reads only the Turn behavior and the deployment, so a child gets the same
 * tools on every path. A child has depth 1 or more, so with maxAgentDepth 0
 * it cannot spawn. With more, a child past the limit still sees startAgent,
 * and the depth check in spawn.ts refuses it.
 */
export function canStartChildAgents(
  agents: AgentTools,
  maxAgentDepth: number,
): boolean {
  return agents === "children" || maxAgentDepth > 0;
}

/**
 * Whether a Turn with these agent tools can use messageAgent. A child agent
 * can always message its parent, even when it is too deep to start child
 * agents of its own.
 */
export function canMessageAgents(
  agents: AgentTools,
  maxAgentDepth: number,
): boolean {
  return (
    canStartChildAgents(agents, maxAgentDepth) ||
    agents === "children_and_parent"
  );
}

/** Bind the agent tools that the Turn lists. */
export function bindAgentTools(
  run: AgentRun,
  agents: AgentTools,
  maxAgentDepth: number,
): Pick<ToolRuntimeContext, "spawnAgent" | "messageAgent"> {
  const { bindSpawnAgent, bindMessageAgent } = run.environment ?? {};
  if (!bindSpawnAgent) return {};
  const spawnAgent = canStartChildAgents(agents, maxAgentDepth)
    ? bindSpawnAgent(run)
    : undefined;
  const messageAgent = canMessageAgents(agents, maxAgentDepth)
    ? bindMessageAgent?.(run, agents)
    : undefined;
  return {
    ...(spawnAgent ? { spawnAgent } : undefined),
    ...(messageAgent ? { messageAgent } : undefined),
  };
}
