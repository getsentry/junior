import { Agent, type AgentEvent } from "@earendil-works/pi-agent-core";
import type { FileUpload } from "chat";
import { recordAgentsInstructionsUpdated } from "@/threads/agents-instructions-events";
import type { AppContext } from "@/app/context-types";
import {
  extractGenAiUsageAttributes,
  logException,
  logInfo,
  logWarn,
  normalizeGenAiFinishReason,
  serializeGenAiAttribute,
  setSpanAttributes,
  setTags,
  summarizeMessageText,
  withLogContext,
  withSpan,
  type LogContext,
  type SetSpanAttributes,
} from "@/chat/logging";
import { resolveThreadConfiguration } from "@/chat/configuration/thread";
import { leadContext } from "@/lead/context";
import { readThreadSpace } from "@/spaces/configuration";
import { SkillSandbox } from "@/chat/sandbox/skill-sandbox";
import { findSkillByName, parseSkillInvocations } from "@/chat/skills";
import { McpToolManager } from "@/chat/mcp/tool-manager";
import {
  loadConnectedMcpProviders,
  loadThreadSkillNames,
  recordToolExecutionStarted,
  recordMcpProviderConnected,
} from "@/threads/projection";
import {
  contextProvenance,
  instructionActors,
  instructionProvenanceFor,
  type ThreadMessageProvenance,
} from "@/threads/provenance";
import {
  EMPTY_USER_INTENT,
  isRequesterInstruction,
  requesterIntentParts,
} from "@/chat/agent/user-intent";
import { isUserActor, type Actor } from "@/chat/actor";
import {
  actorLogContext,
  credentialUserSubjectId,
} from "@/chat/credentials/context";
import { GEN_AI_PROVIDER_NAME, getGatewayApiKey } from "@/chat/pi/client";
import { resolveGatewayModel } from "@/chat/pi/gateway-models";
import {
  readAgentHistory,
  type AgentRequestStreamFn,
  withAgentRequest,
  writeAgentHistory,
} from "@/chat/pi/agent-history";
import type { PiMessage } from "@/core/model/pi-messages";
import { createContextImageFitter } from "@/chat/images/model-fit";
import { createRepositoryInstructionsContext } from "@/chat/agent/repository-context";
import {
  extractAssistantText,
  getUserMessageInstructionText,
  isAssistantMessage,
} from "@/chat/pi/transcript";
import { tracedModelStreamFor } from "@/chat/pi/model-streams";
import { withChatStreamTelemetry } from "@/chat/pi/chat-span";
import { createCacheWarmingRecorder } from "@/chat/cache-warming/recorder";
import { shouldEmitDevAgentTrace } from "@/chat/runtime/dev-agent-trace";
import {
  isTurnInputCommitLostError,
  TurnInputCommitLostError,
} from "@/chat/runtime/turn";
import type { AgentRunOutcome } from "@/chat/runtime/agent-run-outcome";
import {
  asksPerson,
  buildTurnResult,
  isCutOffStopReason,
} from "@/chat/services/turn-result";
import {
  isAnswerToolName,
  readTurnAnswer,
  leadReactions,
  remindMissingAnswer,
} from "@/chat/turn-answer";
import { decideReply } from "@/chat/services/assistant-reply";
import {
  ProviderError,
  getProviderErrorAttributes,
  isProviderRetryError,
} from "@/chat/services/provider-error";
import { findInErrorChain } from "@/chat/sandbox/errors";
import { isRetryableSandboxFailure } from "@/chat/sandbox/provider";
import { captureTurnFailure } from "@/chat/services/turn-failure-response";
import {
  nextProviderRetry,
  nextRefusalFallback,
} from "@/chat/services/provider-retry";
import { nextEmptyOutputContinuation } from "@/chat/services/empty-output-continuation";
import { getDiscardedRetryUsage } from "@/chat/agent/retry-usage";
import { projectTimedOutToolResult } from "@/chat/tool-support/timed-out-tool-result";
import { toPiReasoningLevel } from "@/chat/reasoning-level";
import {
  addAgentTurnUsage,
  agentTurnCostUsd,
  hasAgentTurnUsage,
  type AgentTurnUsage,
  extractGenAiUsageSummary,
} from "@/usage";
import {
  AuthPausePersistenceError,
  AuthorizationFlowDisabledError,
  AuthorizationPauseError,
} from "@/chat/services/auth-pause";
import {
  GATED_TURN_LIMIT_WRAP_UP_MESSAGE,
  MAX_FAILED_ANSWER_CALLS_PAST_LIMIT,
  TURN_LIMIT_WRAP_UP_MESSAGE,
  TurnBudgetExceededError,
  TurnToolCallLimitExceededError,
  createTurnLimitGate,
  isTurnExecutionLimitExceededError,
} from "@/chat/services/turn-limit";
import {
  resolveThreadPrivacy,
  runWithThreadPrivacy,
  toCanonicalOutputMessage,
  toGenAiMessagesTraceAttributes,
  type ThreadPrivacy,
} from "@/chat/thread-privacy";
import type { ThreadKind } from "@/threads/store";
import { isPersonInput, turnBehavior } from "@/threads/kind-behavior";
import {
  RetryableDeliveryError,
  assertRunConsistency,
  actorFromRun,
  surfaceFromRun,
  type AgentRun,
} from "@/chat/agent/types";
import { actionConfirmationRetryMessages } from "@/chat/agent/action-confirmation-retry";
import { loadTurnCheckpoint } from "@/chat/task-execution/checkpoint";
import { loadTurnStart } from "@/threads/turn-lifecycle";
import { savedTurnMessages } from "@/chat/task-execution/turn-membership";
import {
  discoverRunSkills,
  loadInvokedSkills,
  restoreActiveSkill,
  skillInvocationText,
} from "@/chat/agent/skills";
import { missingAutomationSkillReason } from "@/automations/skill";
import {
  assemblePrompt,
  buildPromptInput,
  buildSteeringPiMessage,
  loadPromptTurnContext,
} from "@/chat/agent/prompt";
import {
  createPromptHookContext,
  createRunSandbox,
  wireAgentTools,
} from "@/chat/agent/tools";
import { createResumeState, type ResumeState } from "@/chat/agent/resume";
import { sleep } from "@/chat/sleep";
import { getAgentContextCompactionTriggerTokens } from "@/chat/services/context-budget";
import { estimateRequestOverheadTokens } from "@/chat/services/token-estimate";
import { compat__writeCompactionPlan } from "@/chat/services/compat__compaction-pending";
import { compactWithPreparedSummary } from "@/chat/services/context-compaction-swap";
import {
  agentRequestPrefix,
  lastRequestInputSize,
  requestBackgroundCompaction,
} from "@/chat/services/background-compaction";
import { createNextInputTracker } from "@/chat/services/context-compaction-telemetry";
import {
  buildAgentModelRequest,
  CONTEXT_COMPACTION_PROMPT_NAME,
  requestContextSummary,
} from "@/chat/agent/context-summary";
import { exclusiveToolName } from "@/chat/agent/exclusive-tools";
import {
  createToolBatchStats,
  recordToolBatch,
  toolBatchSpanAttributes,
} from "@/chat/agent/tool-batch";
import { mapBounded } from "@/fan-out";
import { loadModelSession } from "@/core/history/base";
import { loadForkPromptLocation } from "@/threads/fork-prompt";

const AGENT_ABORT_SETTLE_GRACE_MS = 5_000;

class AssistantMessageDeliveryError extends Error {
  readonly originalError: unknown;

  constructor(originalError: unknown) {
    super("Assistant message delivery failed");
    this.originalError = originalError;
  }
}

function waitForAbortSettlement(
  promise: Promise<unknown>,
  timeoutMs: number,
): Promise<boolean> {
  return new Promise((resolve) => {
    let done = false;
    const timeoutId = setTimeout(() => {
      if (!done) {
        done = true;
        resolve(false);
      }
    }, timeoutMs);
    timeoutId.unref?.();

    promise.then(
      () => {
        if (!done) {
          done = true;
          clearTimeout(timeoutId);
          resolve(true);
        }
      },
      () => {
        if (!done) {
          done = true;
          clearTimeout(timeoutId);
          resolve(true);
        }
      },
    );
  });
}

export async function executeAgentRun(
  app: AppContext,
  run: AgentRun,
  streamFn?: AgentRequestStreamFn,
): Promise<AgentRunOutcome> {
  if (!run.destination) {
    throw new TypeError("Assistant reply generation requires a destination");
  }
  const thread = await app.stores.conversations.get({
    conversationId: run.conversationId,
  });
  if (!thread && run.parentConversationId) {
    throw new Error(`Child Thread ${run.conversationId} has no Thread row`);
  }
  const visibility = thread?.visibility;
  const threadPrivacy = resolveThreadPrivacy({
    visibility,
  });
  const actor = actorFromRun(run);
  const runLogContext: LogContext = {
    conversationId: run.conversationId,
    platform:
      run.source.kind === "slack" ||
      run.source.kind === "web" ||
      run.source.kind === "local"
        ? run.source.kind
        : undefined,
    messageConversationId:
      run.source.kind === "slack"
        ? run.conversationId
        : run.source.kind === "web" || run.source.kind === "local"
          ? run.source.conversationId
          : run.conversationId,
    destinationName:
      run.location?.channelId ??
      (run.source.kind === "slack"
        ? run.source.channelId
        : run.source.kind === "web" || run.source.kind === "local"
          ? run.source.conversationId
          : run.conversationId),
    ...actorLogContext(actor, run.credentialContext),
    runId: run.runId,
    assistantUserName: app.config.bot.name,
  };
  return withLogContext(runLogContext, () =>
    runWithThreadPrivacy(threadPrivacy, async () =>
      reportFailedRun(
        await executeAgentRunInPrivacyContext(
          app,
          run,
          {
            /*
             * TODO(dcramer): Remove the `thread` case one release after #3060
             * step 3. An Automation run in progress at deploy is stored as
             * `thread`.
             */
            kind: run.dispatch?.declaresResult
              ? "automation"
              : (thread?.kind ?? "thread"),
            hasParent: Boolean(thread?.parentConversationId),
          },
          threadPrivacy,
          runLogContext,
          streamFn,
        ),
        run.signal,
      ),
    ),
  );
}

function reportFailedRun(
  outcome: AgentRunOutcome,
  signal: AbortSignal | undefined,
): AgentRunOutcome {
  if (
    outcome.status !== "completed" ||
    outcome.result.diagnostics.outcome === "success" ||
    signal?.aborted
  ) {
    return outcome;
  }
  return {
    ...outcome,
    result: captureTurnFailure(outcome.result, logException),
  };
}

async function executeAgentRunInPrivacyContext(
  app: AppContext,
  run: AgentRun,
  storedThread: {
    kind: ThreadKind;
    hasParent: boolean;
  },
  threadPrivacy: ThreadPrivacy | undefined,
  runLogContext: LogContext,
  streamFn: AgentRequestStreamFn | undefined,
): Promise<AgentRunOutcome> {
  const bot = app.config.bot;
  const modelStream = streamFn ?? tracedModelStreamFor(app);
  const threadId = run.conversationId;
  const turnId = run.turnId;
  const personInput = isPersonInput(run.source.kind);
  const behavior = turnBehavior({ ...storedThread, personInput });
  const input = {
    actor: run.instruction.actor,
    messageText: run.instruction.text,
    userAttachments: run.instruction.attachments
      ? [...run.instruction.attachments]
      : undefined,
    inboundAttachmentCount: run.instruction.inboundAttachmentCount,
    omittedImageAttachmentCount: run.instruction.omittedImageAttachmentCount,
    piMessages: run.history ? [...run.history.messages] : undefined,
    conversationContext: run.instruction.context,
  };
  const routing = {
    actor: run.actor,
    credentialContext: run.credentialContext,
    source: run.source,
    slackChannel: run.slackChannel,
    slackActionToken: run.slackActionToken,
    destination: run.destination,
    surface: run.surface,
    dispatch: run.dispatch,
    toolChannelId: run.toolChannelId,
  };
  const policy = {
    disabledFeatures: run.disabledFeatures,
    turnDeadlineAtMs: run.deadlineAtMs,
    signal: run.signal,
    reasoningLevel: run.reasoning,
    configuration: run.environment?.configuration,
    locationConfiguration: run.environment?.locationConfiguration,
    skillDirs: run.environment?.skillDirs,
    sandboxTracePropagation: run.environment?.sandboxTracePropagation,
    sandboxEgressSignals: run.environment?.sandboxEgressSignals,
    toolOverrides: run.environment?.toolOverrides,
  };
  const signal = policy.signal;
  const state = run.state ?? {};
  const observers = {
    onStatus: run.onEvent
      ? async (status: { text: string }) => {
          await run.onEvent?.({ type: "status", text: status.text });
        }
      : undefined,
    onToolInvocation: run.onEvent
      ? async (invocation: {
          params: Record<string, unknown>;
          toolCallId: string;
          toolName: string;
        }) => {
          await run.onEvent?.({
            type: "tool_started",
            params: invocation.params,
            toolCallId: invocation.toolCallId,
            toolName: invocation.toolName,
          });
        }
      : undefined,
    onToolResult: run.onEvent
      ? async (
          report: import("@/chat/tool-support/tool-execution-report").ToolExecutionReport,
        ) => {
          await run.onEvent?.({ type: "tool_finished", report });
        }
      : undefined,
  };
  const delivery = behavior.gated ? undefined : run.delivery;
  const authorization = run.authorization;
  const durability = run.durability ?? {};

  signal?.throwIfAborted();

  assertRunConsistency(run, storedThread);

  const replyStartedAtMs = Date.now();
  const configuredTurnDeadlineAtMs = replyStartedAtMs + bot.turnTimeoutMs;
  const policyTurnDeadlineAtMs =
    typeof policy.turnDeadlineAtMs === "number" &&
    Number.isFinite(policy.turnDeadlineAtMs)
      ? Math.floor(policy.turnDeadlineAtMs)
      : undefined;
  const turnDeadlineAtMs =
    policyTurnDeadlineAtMs === undefined
      ? configuredTurnDeadlineAtMs
      : Math.min(configuredTurnDeadlineAtMs, policyTurnDeadlineAtMs);
  const turnTimeoutBudgetMs = Math.max(0, turnDeadlineAtMs - replyStartedAtMs);

  let resume: ResumeState | undefined;
  let lastKnownSandboxRef = state.sandboxRef;
  let mcpToolManager: McpToolManager | undefined;
  let closeTools: (() => Promise<void>) | undefined;
  let preAgentSetup: Promise<unknown> | undefined;
  let connectedMcpProviders = new Set<string>();
  let turnUsage: AgentTurnUsage | undefined;
  let priorPhaseUsage: AgentTurnUsage | undefined;
  let agent: Agent | undefined;
  let acceptedToolFreeAssistant = false;
  const generatedFiles: FileUpload[] = [];
  const toolCalls: string[] = [];
  let shouldTrace = false;
  let getSandboxRef: (() => typeof state.sandboxRef) | undefined;
  const reasoningLevel = policy.reasoningLevel ?? bot.reasoningLevel;
  let activeModelId = bot.modelId;
  const actor = actorFromRun(run);
  const surface = surfaceFromRun(run);
  const runSource = routing.source;
  const slackSource = runSource.kind === "slack" ? runSource : undefined;
  const userInput = input.messageText;
  const credentialUserId = run.credentialContext
    ? credentialUserSubjectId(run.credentialContext)
    : undefined;
  const recordConnectedMcpProvider = async (provider: string) => {
    if (connectedMcpProviders.has(provider)) {
      return;
    }
    if (credentialUserId) {
      await recordMcpProviderConnected(app, {
        conversationId: threadId,
        provider,
        credentialSubjectId: credentialUserId,
      });
    }
    connectedMcpProviders.add(provider);
  };
  const requireThreadLease = async (
    action: "reply" | "save",
  ): Promise<void> => {
    if (durability.checkIn && !(await durability.checkIn())) {
      throw new TurnInputCommitLostError(
        `Thread Lease lost before ${action} for conversation=${threadId} turn=${turnId}`,
      );
    }
  };
  const recordActiveMcpProviders = async () => {
    if (!mcpToolManager) {
      return;
    }
    await mapBounded(mcpToolManager.getActiveProviders(), (provider) =>
      recordConnectedMcpProvider(provider),
    );
  };
  try {
    shouldTrace = shouldEmitDevAgentTrace(app);
    const spanContext: LogContext = { modelId: activeModelId };

    const forkPromptLocation = await loadForkPromptLocation(
      app.sql,
      threadId,
      behavior.promptMode,
    );

    const availableSkills = await discoverRunSkills(app, {
      skillDirs: policy.skillDirs,
    });
    if (shouldTrace) {
      const inboundAttachmentCount = input.inboundAttachmentCount ?? 0;
      const promptAttachmentCount = input.userAttachments?.length ?? 0;
      logInfo("agent.message.received", {
        "app.message.kind": "user_inbound",
        "app.message.length": userInput.length,
        "app.message.input": summarizeMessageText(userInput),
        "app.message.attachment_count": inboundAttachmentCount,
        "app.message.prompt_attachment_count": promptAttachmentCount,
        "messaging.message.id": slackSource?.messageTs ?? "",
      });
    }
    const dispatchSkill = run.dispatch?.skill;
    const invokedSkillNames = dispatchSkill
      ? [dispatchSkill]
      : parseSkillInvocations(skillInvocationText(run, actor), availableSkills);
    if (dispatchSkill && !findSkillByName(dispatchSkill, availableSkills)) {
      throw new Error(missingAutomationSkillReason(dispatchSkill));
    }
    const skillSandbox = new SkillSandbox(availableSkills);

    const [checkpoint, turnStart] = await Promise.all([
      loadTurnCheckpoint(app, { conversationId: threadId, turnId }),
      loadTurnStart(app, threadId, turnId),
    ]);
    const resumedFromSessionRecord = checkpoint.resumed;
    const currentSliceId = checkpoint.sliceId;
    const existingSessionRecord = checkpoint.record;
    const turnStartProvenance =
      run.instruction.provenance ?? instructionProvenanceFor(actor);
    const requester = turnStartProvenance.actor;
    const committedInstructionProvenance: ThreadMessageProvenance[] = [
      ...(existingSessionRecord?.piMessageProvenance ?? []),
      ...(existingSessionRecord?.actors ?? []).map(instructionProvenanceFor),
      ...(resumedFromSessionRecord ? [] : [turnStartProvenance]),
    ];
    const runActors = (): Actor[] =>
      instructionActors(committedInstructionProvenance);
    const savedTurn = existingSessionRecord
      ? savedTurnMessages(existingSessionRecord, turnStart)
      : [];
    const currentTurnMessages = savedTurn.map(({ message }) => message);
    const promptSaved = existingSessionRecord?.promptSaved === true;
    const guardianIntentParts = savedTurn.flatMap(({ message, provenance }) => {
      if (!isRequesterInstruction(provenance, requester)) {
        return [];
      }
      const text = getUserMessageInstructionText(message);
      return text ? [text] : [];
    });
    if (!resumedFromSessionRecord || guardianIntentParts.length === 0) {
      const [text] = requesterIntentParts(
        [{ text: userInput, provenance: turnStartProvenance }],
        requester,
      );
      guardianIntentParts.push(text ?? EMPTY_USER_INTENT);
    }
    const currentUserIntent = (): string => guardianIntentParts.join("\n\n");
    resume = createResumeState(app, {
      channelName: routing.slackChannel?.name,
      ...(routing.credentialContext &&
      "subject" in routing.credentialContext &&
      routing.credentialContext.subject
        ? { credentialSubject: routing.credentialContext.subject }
        : undefined),
      ...(run.instruction.watch ? { watch: run.instruction.watch } : undefined),
      destination: routing.destination,
      ...(routing.dispatch?.id
        ? { dispatchId: routing.dispatch.id }
        : undefined),
      durability,
      recordActiveMcpProviders,
      actor,
      runSource,
      conversationId: threadId,
      turnId,
      checkpoint,
      startedAtMs: replyStartedAtMs,
      surface,
      turnStart,
      historySeqs: run.history?.seqs ?? [],
      maxSlicesPerTurn: bot.maxSlicesPerTurn,
    });
    const runResume = resume;
    const recordParentToolExecutionStart = async (event: {
      args: unknown;
      toolCallId: string;
      toolName: string;
    }) => {
      try {
        await recordToolExecutionStarted(app, {
          conversationId: threadId,
          idempotencyKey: undefined,
          toolCallId: event.toolCallId,
          toolName: event.toolName,
        });
      } catch (error) {
        logException(error, "agent.turn.session_log_append.failed", {
          "gen_ai.tool.name": event.toolName,
        });
      }
    };
    const [configurationValues, space] = await Promise.all([
      resolveThreadConfiguration(app, {
        configuration: policy.configuration,
        conversationId: threadId,
        locationConfiguration: policy.locationConfiguration,
      }),
      readThreadSpace(app, threadId),
    ]);

    const priorPiMessages = resumedFromSessionRecord
      ? existingSessionRecord?.piMessages
      : input.piMessages;
    connectedMcpProviders = new Set(
      credentialUserId
        ? await loadConnectedMcpProviders(app, {
            conversationId: threadId,
            credentialSubjectId: credentialUserId,
          })
        : [],
    );

    const threadSkillNames = await loadThreadSkillNames(app, threadId);

    const invokedSkills = await loadInvokedSkills(app, {
      availableSkills,
      conversationId: threadId,
      invokedSkillNames,
      resumed: resumedFromSessionRecord,
      skillSandbox,
    });
    await restoreActiveSkill(app, {
      currentTurnMessages,
      resumed: resumedFromSessionRecord,
      skillSandbox,
    });
    const preAgentPromptMessages = (): PiMessage[] =>
      existingSessionRecord?.piMessages ?? [...(input.piMessages ?? [])];

    const runSandbox = await createRunSandbox({
      app,
      availableSkills,
      configurationValues,
      currentActor: actor,
      currentActors: runActors,
      durability,
      onSandboxRefChanged: (sandboxRef) => {
        lastKnownSandboxRef = sandboxRef;
      },
      run,
      skillSandbox,
      spanContext,
      rotateOldSession: !resumedFromSessionRecord,
      state,
    });
    closeTools = async () => runSandbox.agentSandbox.close();
    getSandboxRef = () => runSandbox.agentSandbox.sandboxRef();

    // ── Prompt input ─────────────────────────────────────────────────
    // A pending Workspace switch runs before the prompt and AGENTS.md read.
    const switchPendingWorkspaces =
      behavior.promptMode === "lead"
        ? undefined
        : run.instruction.switchPendingWorkspaces;
    const instruction = switchPendingWorkspaces
      ? {
          ...run.instruction,
          ...(await switchPendingWorkspaces(
            (workspace, switchSignal) =>
              runSandbox.agentSandbox.switchWorkspace(workspace, switchSignal),
            signal,
          )),
        }
      : run.instruction;
    const { contextContentParts, userContentParts } = buildPromptInput({
      instruction,
      invokedSkills,
    });
    const repositoryInstructionsPromise =
      behavior.promptMode !== "lead" && runSandbox.agentSandbox.sandboxRef()
        ? runSandbox.agentSandbox
            .captureRepositoryInstructions()
            .catch((error: unknown) => {
              logException(error, "agent.agents_instructions.read.failed");
              return undefined;
            })
        : Promise.resolve(undefined);
    const promptTurnContextPromise = loadPromptTurnContext(app, {
      lead: behavior.promptMode === "lead",
      context: createPromptHookContext({ actor, app, run }),
      currentActor: actor,
      existingTurnMessages: currentTurnMessages,
      priorPiMessages,
      promptSaved,
      resumedFromSessionRecord,
      turnId,
      userContentParts,
    });
    preAgentSetup = Promise.allSettled([
      repositoryInstructionsPromise,
      promptTurnContextPromise,
    ]);

    let pendingPiHookError: Error | undefined;
    const answerCallsPastLimit = new Set<string>();
    let failedAnswerCallsPastLimit = 0;
    const terminatingToolCallIds = new Set<string>();
    let discardedRetryUsage: AgentTurnUsage | undefined;
    const turnLimitGate = createTurnLimitGate(runResume.turnLimitWrappedUp);
    const currentAgentMessages = (): PiMessage[] =>
      agent ? readAgentHistory(agent.state.messages) : [];
    const setAgentHistory = (messages: readonly PiMessage[]): void => {
      agent!.state.messages = writeAgentHistory(
        agent!.state.messages,
        messages,
      );
    };
    const usageSinceCurrentBoundary = (
      messages: PiMessage[],
    ): AgentTurnUsage | undefined => {
      const usage = extractGenAiUsageSummary(
        ...messages
          .slice(runResume.beforeMessageCount)
          .filter(isAssistantMessage),
      );
      return hasAgentTurnUsage(usage) ? usage : undefined;
    };
    let baseInstructions = "";

    setTags({
      ...runLogContext,
      modelId: activeModelId,
    });

    const wiring = await wireAgentTools({
      abortAgent: () => agent?.abort(),
      app,
      behavior,
      currentActor: actor,
      currentAgentMessages,
      currentTurnMessages,
      currentUserIntent,
      availableSkills,
      configurationValues,
      connectedMcpProviders,
      conversationPrivacy: threadPrivacy,
      spaceId: space?.id,
      durability,
      forkPromptLocation,
      authorization,
      generatedFiles,
      invokedSkillNames,
      conversationSkillNames: threadSkillNames,
      onEvent: run.onEvent,
      onFatalToolError(error) {
        pendingPiHookError = error;
        agent?.abort();
      },
      preAgentPromptMessages,
      recordConnectedMcpProvider,
      resume: runResume,
      run,
      sandbox: runSandbox,
      skillSandbox,
      spanContext,
      state,
      supportsImageInput: () =>
        resolveGatewayModel(activeModelId).input.includes("image"),
      surface,
      toolCalls,
      userInput,
    });
    mcpToolManager = wiring.mcpToolManager;
    closeTools = wiring.close;
    const [initialRepositoryInstructions, promptTurnContext] =
      await Promise.all([
        repositoryInstructionsPromise,
        promptTurnContextPromise,
      ]);
    const recordAgentsTransition = async (
      instructions: typeof initialRepositoryInstructions,
    ) => {
      try {
        await recordAgentsInstructionsUpdated(app, {
          conversationId: threadId,
          instructions,
          turnId,
        });
      } catch (error) {
        logException(error, "agent.agents_instructions_event.append.failed");
      }
    };
    if (initialRepositoryInstructions) {
      await recordAgentsTransition(initialRepositoryInstructions);
    }
    const getPendingAuthPause = wiring.getPendingAuthPause;
    const {
      baseInstructions: assembledBaseInstructions,
      contextContentParts: promptContextContentParts,
      inputMessages,
      inputMessagesAttribute,
      platform: promptPlatform,
      promptTimestamp: restoredPromptTimestamp,
      promptHistoryMessages,
      sectionsMessage,
      shouldPromptAgent,
      turnContexts,
      userContentParts: promptUserContentParts,
    } = await assemblePrompt(app, {
      activeMcpCatalogs: wiring.activeMcpCatalogs,
      bot,
      forkPromptLocation,
      promptMode: behavior.promptMode,
      sender: behavior.sender,
      currentActor: actor,
      availableSkills,
      configurationValues,
      contextContentParts,
      conversationPrivacy: threadPrivacy,
      space,
      existingSessionPiMessages: existingSessionRecord?.piMessages,
      existingTurnMessages: currentTurnMessages,
      priorPiMessages,
      promptSaved,
      repositoryInstructions: initialRepositoryInstructions,
      resumedFromSessionRecord,
      run,
      spanContext,
      scriptTools: wiring.scriptTools,
      toolGuidance: wiring.toolGuidance,
      turnContext: promptTurnContext,
      userContentParts,
    });
    baseInstructions = assembledBaseInstructions;
    const repositoryInstructionsContext = createRepositoryInstructionsContext({
      capture: wiring.captureRepositoryInstructions,
      async commit(messages) {
        await runResume.persistSafeBoundary(messages, [contextProvenance]);
      },
      hasSandbox: () =>
        behavior.promptMode !== "lead" && Boolean(wiring.getSandboxRef()),
      onTransition: recordAgentsTransition,
      promptContextContentParts,
      promptHistoryMessages,
      restoredMessages: existingSessionRecord?.piMessages,
      restoredProvenance: existingSessionRecord?.piMessageProvenance,
      setMessages(messages) {
        setAgentHistory(messages);
      },
      shouldPromptAgent,
    });
    runResume.setTurnContexts(turnContexts);
    const summaryStreamFn = withChatStreamTelemetry(
      {
        attributes: {
          "gen_ai.agent.name": app.config.bot.name,
          "gen_ai.prompt.name": CONTEXT_COMPACTION_PROMPT_NAME,
        },
      },
      modelStream,
    );
    const nextInputAfterReplacement = createNextInputTracker();
    const applyActiveContextCompaction = async (
      messages: PiMessage[],
      hookSignal?: AbortSignal,
      pendingMessages?: Array<{
        message: PiMessage;
        provenance: ThreadMessageProvenance;
      }>,
      clearSteeringQueueOnCommit = false,
      pairPendingRuntimeContext = false,
      mode: "blocking" | "active" = "active",
    ): Promise<boolean> => {
      const compaction = await compactWithPreparedSummary(
        {
          app,
          conversationId: threadId,
          modelId: activeModelId,
          contextWindowTokens: bot.contextWindowTokens,
          onCompactionStart: () =>
            observers.onStatus?.({ text: "Compacting context" }),
          pendingMessages,
          mode,
          piMessages: messages,
          requestOverheadTokens: estimateRequestOverheadTokens(
            baseInstructions,
            agent!.state.tools,
            activeModelId,
          ),
          ...(pairPendingRuntimeContext && pendingMessages
            ? {
                runtimeContextMessages: [
                  ...messages,
                  ...pendingMessages.map((entry) => entry.message),
                ],
              }
            : undefined),
          isTurnMessage: (runtimeMessages, index) =>
            runResume.isTurnMessageAt(runtimeMessages, index),
          signal: hookSignal,
        },
        async (summaryMessages, summarySignal) =>
          await requestContextSummary(
            await buildAgentModelRequest(
              agent!,
              summaryMessages,
              summarySignal,
            ),
            summaryStreamFn,
          ),
        compat__writeCompactionPlan({ mode, pendingMessages }),
      );
      if (
        !compaction.compacted ||
        !compaction.piMessages ||
        !compaction.piMessageSeqs
      ) {
        return false;
      }
      const replacement = [...compaction.piMessages];
      runResume.adoptReplacement(replacement, compaction.piMessageSeqs);
      setAgentHistory(replacement);

      priorPhaseUsage = addAgentTurnUsage(
        priorPhaseUsage,
        usageSinceCurrentBoundary(messages),
      );
      await runResume.requireDurableInputCheckpoint(replacement);
      nextInputAfterReplacement.replaced(
        mode,
        getAgentContextCompactionTriggerTokens(
          activeModelId,
          bot.contextWindowTokens,
        ),
      );
      runResume.setBeforeMessageCount(replacement.length);
      if (clearSteeringQueueOnCommit && pendingMessages?.length) {
        agent!.clearSteeringQueue();
      }
      return true;
    };
    const requestBackgroundCompactionAfterModelCall = async (): Promise<void> =>
      await requestBackgroundCompaction(app, {
        history: readAgentHistory(agent!.state.messages),
        prefix: () => agentRequestPrefix(agent!),
        conversationId: threadId,
        conversationPrivacy: threadPrivacy,
        modelId: activeModelId,
        contextWindowTokens: bot.contextWindowTokens,
        queue: run.environment?.backgroundCompactionQueue,
      });
    let assistantMessageDeliveryError:
      | AssistantMessageDeliveryError
      | undefined;
    const deliverAssistantMessage = async (
      message: Parameters<typeof extractAssistantText>[0],
    ): Promise<void> => {
      const decision = decideReply(message);
      if (decision.kind !== "deliver" || !delivery) {
        return;
      }
      try {
        await requireThreadLease("reply");
        await delivery(message);
        acceptedToolFreeAssistant = true;
      } catch (error) {
        assistantMessageDeliveryError = new AssistantMessageDeliveryError(
          error,
        );
        throw assistantMessageDeliveryError;
      }
    };
    const drainSteeringMessages = async (): Promise<
      Array<{
        message: PiMessage;
        provenance: ThreadMessageProvenance;
      }>
    > => {
      if (!durability.drainSteeringMessages) {
        return [];
      }

      const acceptedMessages: Array<{
        message: PiMessage;
        provenance: ThreadMessageProvenance;
      }> = [];
      try {
        let steeredMessageCount = 0;
        await durability.drainSteeringMessages(async (messages) => {
          const piMessages = messages.map(buildSteeringPiMessage);
          if (piMessages.length === 0) {
            return;
          }
          const last = piMessages.at(-1);
          if (
            behavior.promptMode === "lead" &&
            last?.role === "user" &&
            Array.isArray(last.content)
          ) {
            last.content.push({
              type: "text",
              text: await leadContext(app.sql.db(), run.conversationId),
            });
          }
          await runResume.requireDurableInputCheckpoint(
            [...currentAgentMessages(), ...piMessages],
            messages.map((message) => message.provenance),
          );
          committedInstructionProvenance.push(
            ...messages.map((message) => message.provenance),
          );
          guardianIntentParts.push(
            ...requesterIntentParts(messages, requester),
          );
          for (const message of piMessages) {
            agent!.steer(message);
          }
          acceptedMessages.push(
            ...piMessages.map((message, index) => ({
              message,
              provenance: messages[index]!.provenance,
            })),
          );
          steeredMessageCount += piMessages.length;
        });
        if (steeredMessageCount > 0) {
          logInfo("agent.turn.steering_messages.accepted", {
            "app.ai.steering_message_count": steeredMessageCount,
          });
        }
      } catch (error) {
        if (isTurnInputCommitLostError(error)) {
          throw error;
        }
        logWarn("agent.turn.steering_messages_drain.failed", {
          "exception.message":
            error instanceof Error ? error.message : String(error),
        });
      }
      return acceptedMessages;
    };

    const cacheWarming = createCacheWarmingRecorder(
      app,
      threadId,
      {
        userActor: isUserActor(actor) && personInput,
        idleNeedsPendingWork: behavior.idleNeedsPendingWork,
        engine: "main",
      },
      { platform: promptPlatform },
    );
    const toolBatchStats = createToolBatchStats();
    let setAgentSpanAttributes: SetSpanAttributes | undefined;
    let messagesChanged = false;
    const finishModelStep = async (
      event: Extract<AgentEvent, { type: "turn_end" }>,
      runSignal: AbortSignal | undefined,
    ): Promise<void> => {
      const explained = wiring.explainMissingToolResults(
        currentAgentMessages(),
        event.toolResults,
      );
      if (explained) {
        setAgentHistory(explained);
      }
      if (event.toolResults.length > 0) {
        cacheWarming.toolsReturned();
        await requireThreadLease("save");
        await runResume.persistSafeBoundary(currentAgentMessages());
      }
      if (
        runSignal?.aborted ||
        (isAssistantMessage(event.message) &&
          (event.message.stopReason === "error" ||
            event.message.stopReason === "aborted"))
      ) {
        return;
      }
      await durability.checkStop?.();
      signal?.throwIfAborted();
      const boundary = await withSpan(
        "agent.step.prepare",
        "agent.step.prepare",
        {},
        async () => {
          const contextUpdated =
            await repositoryInstructionsContext.applyUpdate(
              currentAgentMessages(),
            );
          const pendingMessages = await drainSteeringMessages();
          const runEnded =
            pendingMessages.length === 0 &&
            event.toolResults.every((result) =>
              terminatingToolCallIds.has(result.toolCallId),
            );
          if (runEnded) {
            await requestBackgroundCompactionAfterModelCall();
          }
          return { contextUpdated, pendingMessages, runEnded };
        },
      );
      messagesChanged = Boolean(explained) || boundary.contextUpdated;
      if (boundary.runEnded) {
        return;
      }
      const yieldError = runResume.prepareYieldIfDue(currentAgentMessages());
      if (yieldError) {
        throw yieldError;
      }
      const compacted = await applyActiveContextCompaction(
        currentAgentMessages(),
        runSignal,
        boundary.pendingMessages,
        true,
      );
      if (compacted) {
        messagesChanged = true;
        return;
      }
      await requestBackgroundCompactionAfterModelCall();
    };
    agent = new Agent({
      getApiKey: () => getGatewayApiKey(app.config.aiGateway.apiKey),
      sessionId: await loadModelSession(app.sql, threadId),
      transformContext: createContextImageFitter(),
      streamFn: withAgentRequest(
        withChatStreamTelemetry(
          {
            attributes: { "gen_ai.agent.name": app.config.bot.name },
            endAttributes: (message) =>
              nextInputAfterReplacement.attributes(
                lastRequestInputSize([message]),
              ),
          },
          cacheWarming.wrap(modelStream),
        ),
        { systemPrompt: baseInstructions, tools: wiring.agentTools },
      ),
      steeringMode: "all",
      beforeToolCall: async ({ assistantMessage, context, toolCall }) => {
        const toolCalls = assistantMessage.content.filter(
          (part) => part.type === "toolCall",
        );
        if (toolCalls.length > 1 && toolCall.id === toolCalls[0]!.id) {
          recordToolBatch(toolBatchStats, toolCalls, context.tools ?? []);
          setAgentSpanAttributes?.(toolBatchSpanAttributes(toolBatchStats));
        }
        const exclusiveTool = exclusiveToolName(toolCalls);
        if (exclusiveTool && toolCalls.length !== 1) {
          return {
            block: true,
            reason: `${exclusiveTool} must be the only tool call in its assistant message; reissue it alone`,
          };
        }
        const toolCallCount = runResume.countToolCall();
        const turnCostUsd =
          agentTurnCostUsd(
            addAgentTurnUsage(
              runResume.priorSliceUsage,
              priorPhaseUsage,
              discardedRetryUsage,
              usageSinceCurrentBoundary(currentAgentMessages()),
            ),
          ) ?? 0;
        const overBudget = turnCostUsd >= bot.maxTurnCostUsd;
        const overLimit = overBudget || toolCallCount > bot.maxToolCallsPerTurn;
        if (behavior.gated && isAnswerToolName(toolCall.name)) {
          if (overLimit || runResume.turnLimitWrappedUp) {
            answerCallsPastLimit.add(toolCall.id);
          }
          return undefined;
        }
        const decision = turnLimitGate({ assistantMessage, overLimit });
        if (decision === "allow") {
          return undefined;
        }
        if (decision === "wrap_up") {
          runResume.markTurnLimitWrappedUp();
          logWarn("agent.turn.limit.wrapped_up", {
            "app.ai.cost.total_usd": turnCostUsd,
            "app.ai.tool_call_count": toolCallCount,
          });
          return {
            block: true,
            reason: behavior.gated
              ? GATED_TURN_LIMIT_WRAP_UP_MESSAGE
              : TURN_LIMIT_WRAP_UP_MESSAGE,
          };
        }
        const limitError =
          toolCallCount > bot.maxToolCallsPerTurn && !overBudget
            ? new TurnToolCallLimitExceededError(bot.maxToolCallsPerTurn)
            : new TurnBudgetExceededError(bot.maxTurnCostUsd);
        pendingPiHookError ??= limitError;
        terminatingToolCallIds.add(toolCall.id);
        return {
          block: true,
          reason: limitError.message,
          terminate: true,
        };
      },
      afterToolCall: async ({ isError, result, toolCall }, signal) => {
        const timedOutResult =
          runResume.timedOut && signal?.aborted
            ? projectTimedOutToolResult(result)
            : undefined;
        const sourceResult = timedOutResult ?? result;
        const projectedResult = wiring.projectActionReviewResult(
          toolCall.id,
          sourceResult,
        );
        const override =
          timedOutResult || projectedResult !== result
            ? projectedResult
            : undefined;
        if (isAnswerToolName(toolCall.name) && !isError && !override) {
          cacheWarming.answerToolEnded(toolCall.name);
          terminatingToolCallIds.add(toolCall.id);
          return { terminate: true };
        }
        if (
          isError &&
          answerCallsPastLimit.has(toolCall.id) &&
          ++failedAnswerCallsPastLimit >= MAX_FAILED_ANSWER_CALLS_PAST_LIMIT
        ) {
          terminatingToolCallIds.add(toolCall.id);
          return { ...override, terminate: true };
        }
        return override;
      },
      prepareNextTurnWithContext: async (nextTurn) => {
        if (!messagesChanged) {
          return undefined;
        }
        messagesChanged = false;
        return {
          context: {
            ...nextTurn.context,
            messages: writeAgentHistory(
              nextTurn.context.messages,
              currentAgentMessages(),
            ),
          },
        };
      },
      initialState: {
        systemPrompt: baseInstructions,
        model: resolveGatewayModel(activeModelId),
        thinkingLevel: toPiReasoningLevel(reasoningLevel),
        tools: wiring.agentTools,
      },
    });

    const unsubscribe = agent.subscribe((event, runSignal) => {
      if (event.type === "tool_execution_start") {
        return recordParentToolExecutionStart(event);
      }
      if (event.type === "turn_end") {
        return finishModelStep(event, runSignal).catch((error: unknown) => {
          pendingPiHookError ??=
            error instanceof Error ? error : new Error(String(error));
          throw error;
        });
      }
      if (event.type === "message_end" && isAssistantMessage(event.message)) {
        const message = event.message;
        const delivery =
          message.stopReason === "error" ||
          isCutOffStopReason(message.stopReason)
            ? undefined
            : deliverAssistantMessage(message);
        return Promise.resolve(delivery).then(
          () => cacheWarming.record(message),
          async (error: unknown) => {
            await cacheWarming.record(message);
            throw error;
          },
        );
      }
      return undefined;
    });

    let newMessages: PiMessage[] = [];
    const turnMessages = () => runResume.turnMessages(currentAgentMessages());
    try {
      if (resumedFromSessionRecord) {
        setAgentHistory(
          shouldPromptAgent
            ? promptHistoryMessages
            : existingSessionRecord!.piMessages,
        );
        runResume.adoptCommittedBoundary(currentAgentMessages());
      } else if (promptHistoryMessages.length > 0) {
        setAgentHistory(promptHistoryMessages);
      }
      if (sectionsMessage) {
        setAgentHistory([...currentAgentMessages(), sectionsMessage]);
      }
      runResume.setBeforeMessageCount(currentAgentMessages().length);

      const authPauseOutcome = await withSpan(
        `invoke_agent ${bot.name}`,
        "gen_ai.invoke_agent",
        spanContext,
        async (setInvokeAgentSpanAttributes) => {
          setAgentSpanAttributes = setInvokeAgentSpanAttributes;
          if (behavior.gated && readTurnAnswer(turnMessages())) {
            return undefined;
          }
          const promptTimestamp = restoredPromptTimestamp ?? Date.now();
          const contextMessage: PiMessage | undefined =
            shouldPromptAgent && promptContextContentParts.length > 0
              ? {
                  role: "user",
                  content: promptContextContentParts,
                  timestamp: promptTimestamp,
                }
              : undefined;
          const freshPromptMessage: PiMessage = {
            role: "user",
            content: promptUserContentParts,
            timestamp: promptTimestamp,
          };
          if (shouldPromptAgent) {
            const promptMessages = [
              ...currentAgentMessages(),
              ...(contextMessage ? [contextMessage] : []),
              freshPromptMessage,
            ];
            runResume.markPromptAdded(promptMessages.length);
            const promptPersisted =
              await runResume.requireDurableInputCheckpoint(promptMessages, [
                turnStartProvenance,
              ]);
            if (promptPersisted) {
              await runResume.commitInput();
            }
          }
          if (contextMessage) {
            setAgentHistory([...currentAgentMessages(), contextMessage]);
          }
          if (!shouldPromptAgent) {
            await repositoryInstructionsContext.applyUpdate(
              currentAgentMessages(),
            );
          }

          const runAgentStep = async (
            run: Promise<unknown>,
            abortRun: () => void = () => agent!.abort(),
          ): Promise<unknown> => {
            let timeoutId: ReturnType<typeof setTimeout> | undefined;
            let removeAbortListener: (() => void) | undefined;
            const timeoutPromise = new Promise<never>((_, reject) => {
              const rejectWithTimeout = () => {
                runResume.markTimedOut();
                abortRun();
                reject(
                  new Error(
                    `Agent turn timed out after ${turnTimeoutBudgetMs}ms`,
                  ),
                );
              };
              const remainingTimeoutMs = turnDeadlineAtMs - Date.now();
              if (remainingTimeoutMs <= 0) {
                rejectWithTimeout();
                return;
              }
              timeoutId = setTimeout(rejectWithTimeout, remainingTimeoutMs);
            });
            const abortPromise = signal
              ? new Promise<never>((_, reject) => {
                  const rejectWithAbort = () => {
                    abortRun();
                    reject(signal.reason);
                  };
                  if (signal.aborted) {
                    rejectWithAbort();
                    return;
                  }
                  signal.addEventListener("abort", rejectWithAbort, {
                    once: true,
                  });
                  removeAbortListener = () =>
                    signal.removeEventListener("abort", rejectWithAbort);
                })
              : undefined;

            let result: unknown;
            try {
              result = await Promise.race(
                abortPromise
                  ? [run, timeoutPromise, abortPromise]
                  : [run, timeoutPromise],
              );
            } catch (error) {
              if (runResume.timedOut) {
                logWarn("agent.turn.timed_out", {
                  "gen_ai.provider.name": GEN_AI_PROVIDER_NAME,
                  "gen_ai.operation.name": "invoke_agent",
                  "gen_ai.request.model": activeModelId,
                  "gen_ai.request.reasoning.level": reasoningLevel,
                  "app.ai.turn_timeout_ms": turnTimeoutBudgetMs,
                  "app.ai.turn_deadline_remaining_ms": Math.max(
                    0,
                    turnDeadlineAtMs - Date.now(),
                  ),
                });
                const settled = await waitForAbortSettlement(
                  run,
                  AGENT_ABORT_SETTLE_GRACE_MS,
                );
                if (!settled) {
                  logWarn("agent.turn.abort_settle.timed_out", {
                    "app.ai.abort_settle_grace_ms": AGENT_ABORT_SETTLE_GRACE_MS,
                  });
                }
                runResume.captureResumeSnapshot(
                  runResume.getResumeSnapshot(currentAgentMessages()),
                );
              }
              const pendingAuthPause = getPendingAuthPause();
              if (pendingAuthPause) {
                runResume.captureResumeSnapshot(
                  runResume.getResumeSnapshot(currentAgentMessages()),
                );
                throw pendingAuthPause;
              }
              if (pendingPiHookError) {
                const hookError = pendingPiHookError;
                pendingPiHookError = undefined;
                throw hookError;
              }
              throw error;
            } finally {
              if (timeoutId) {
                clearTimeout(timeoutId);
              }
              removeAbortListener?.();
            }
            if (pendingPiHookError) {
              const error = pendingPiHookError;
              pendingPiHookError = undefined;
              throw error;
            }
            return result;
          };

          let run: Promise<unknown>;
          const compactionAbortController = new AbortController();
          const compacted = await runAgentStep(
            applyActiveContextCompaction(
              currentAgentMessages(),
              compactionAbortController.signal,
              shouldPromptAgent
                ? [
                    {
                      message: freshPromptMessage,
                      provenance: turnStartProvenance,
                    },
                  ]
                : undefined,
              false,
              Boolean(contextMessage),
              "blocking",
            ),
            () => compactionAbortController.abort(),
          );
          run =
            shouldPromptAgent && !compacted
              ? agent!.prompt(freshPromptMessage)
              : agent!.continue();
          discardedRetryUsage = undefined;
          let actionConfirmationRetryUsed = false;
          let answerReminderUsed = !behavior.gated;
          let providerRetryAttempt = 0;
          let refusalFallbackUsed = false;
          let emptyOutputAttempt = 0;
          const prepareRetry = async (messages: PiMessage[]): Promise<void> => {
            discardedRetryUsage = addAgentTurnUsage(
              discardedRetryUsage,
              getDiscardedRetryUsage(currentAgentMessages(), messages),
            );
            setAgentHistory(messages);
            await runResume.persistSafeBoundary(messages);
            signal?.throwIfAborted();
          };
          try {
            /* oxlint-disable no-await-in-loop -- The agent runs one step at a time, and each retry follows the step before. */
            for (;;) {
              await runAgentStep(run);
              if (assistantMessageDeliveryError) {
                throw assistantMessageDeliveryError;
              }
              signal?.throwIfAborted();

              newMessages = currentAgentMessages().slice(
                runResume.beforeMessageCount,
              );
              const outputMessages = newMessages.filter(isAssistantMessage);
              const outputMessagesAttribute = serializeGenAiAttribute(
                threadPrivacy === "public"
                  ? outputMessages.map(toCanonicalOutputMessage)
                  : undefined,
              );
              const lastAssistant = outputMessages.at(-1);
              const usageSummary = extractGenAiUsageSummary(...outputMessages);
              const currentUsage = hasAgentTurnUsage(usageSummary)
                ? usageSummary
                : undefined;
              const currentPhaseUsage = addAgentTurnUsage(
                discardedRetryUsage,
                currentUsage,
              );
              turnUsage = addAgentTurnUsage(priorPhaseUsage, currentPhaseUsage);
              setSpanAttributes({
                ...(outputMessagesAttribute
                  ? { "gen_ai.output.messages": outputMessagesAttribute }
                  : undefined),
                ...toGenAiMessagesTraceAttributes(
                  "gen_ai.output",
                  outputMessages,
                ),
                ...(lastAssistant
                  ? {
                      "gen_ai.response.finish_reasons": [
                        normalizeGenAiFinishReason(lastAssistant.stopReason),
                      ],
                    }
                  : undefined),
                ...extractGenAiUsageAttributes(currentPhaseUsage),
              });
              const pendingAuthPause = getPendingAuthPause();
              if (pendingAuthPause) {
                runResume.captureResumeSnapshot(
                  runResume.getResumeSnapshot(currentAgentMessages()),
                );
                throw pendingAuthPause;
              }

              const confirmationRetry = actionConfirmationRetryUsed
                ? undefined
                : actionConfirmationRetryMessages(currentAgentMessages());
              if (confirmationRetry) {
                actionConfirmationRetryUsed = true;
                await prepareRetry(confirmationRetry);
                run = agent!.continue();
                continue;
              }

              const answerReminder =
                answerReminderUsed ||
                failedAnswerCallsPastLimit >= MAX_FAILED_ANSWER_CALLS_PAST_LIMIT
                  ? undefined
                  : remindMissingAnswer(
                      currentAgentMessages(),
                      turnMessages(),
                      behavior,
                    );
              if (answerReminder) {
                answerReminderUsed = true;
                setAgentHistory(answerReminder);
                await runResume.persistSafeBoundary(answerReminder);
                logWarn("agent.turn.answer.reminded", {});
                run = agent!.continue();
                continue;
              }

              if (
                behavior.promptMode === "lead" &&
                lastAssistant?.stopReason === "stop"
              )
                break;

              const emptyOutputContinuation = nextEmptyOutputContinuation({
                attempt: emptyOutputAttempt,
                lastAssistant,
                messages: currentAgentMessages(),
              });
              if (emptyOutputContinuation.kind === "retry") {
                emptyOutputAttempt += 1;
                await prepareRetry(emptyOutputContinuation.messages);
                logWarn("agent.turn.empty_output.retrying", {
                  "app.ai.empty_output.attempt": emptyOutputAttempt,
                });
                run = agent!.continue();
                continue;
              }
              if (emptyOutputContinuation.kind === "exhausted") {
                logWarn("agent.turn.empty_output.exhausted", {
                  "app.ai.empty_output.attempt": emptyOutputAttempt,
                });
              }

              const providerRetry = nextProviderRetry({
                attempt: providerRetryAttempt,
                failure: lastAssistant,
                messages: currentAgentMessages(),
              });
              if (!providerRetry) {
                const refusalFallback = refusalFallbackUsed
                  ? undefined
                  : nextRefusalFallback({
                      failure: lastAssistant,
                      fallbackModelId: bot.refusalFallbackModelId,
                      messages: currentAgentMessages(),
                    });
                if (!refusalFallback) {
                  break;
                }
                refusalFallbackUsed = true;
                await prepareRetry(refusalFallback.messages);
                logWarn("agent.turn.refusal_fallback", {
                  "gen_ai.request.model": activeModelId,
                  "app.ai.refusal_fallback.model": refusalFallback.modelId,
                });
                activeModelId = refusalFallback.modelId;
                agent!.state.model = resolveGatewayModel(activeModelId);
                run = agent!.continue();
                continue;
              }

              providerRetryAttempt += 1;
              await prepareRetry(providerRetry.messages);
              logWarn("agent.turn.provider.retrying", {
                ...getProviderErrorAttributes(providerRetry.providerError),
                "app.ai.provider_error.retry_attempt": providerRetryAttempt,
              });
              await sleep(providerRetry.delayMs, signal);
              run = agent!.continue();
            }
            /* oxlint-enable no-await-in-loop */
          } catch (error) {
            if (error instanceof AuthorizationPauseError) {
              return await runResume.parkForAuth(error, turnUsage);
            }
            throw error;
          }
          return undefined;
        },
        {
          "gen_ai.operation.name": "invoke_agent",
          "gen_ai.agent.model": activeModelId,
          "gen_ai.agent.reasoning.level": reasoningLevel,
          "gen_ai.output.type": "text",
          ...(threadPrivacy
            ? { "app.conversation.privacy": threadPrivacy }
            : undefined),
          "app.ai.session.conversation_id": threadId,
          "app.ai.turn.session_id": turnId,
          ...(currentSliceId
            ? { "app.ai.turn.slice_id": currentSliceId }
            : undefined),
          ...toGenAiMessagesTraceAttributes("gen_ai.input", inputMessages),
          ...(inputMessagesAttribute
            ? { "gen_ai.input.messages": inputMessagesAttribute }
            : undefined),
        },
      );
      if (authPauseOutcome) {
        return authPauseOutcome;
      }
    } finally {
      unsubscribe();
      await cacheWarming.stop();
    }

    await requireThreadLease("save");
    await recordActiveMcpProviders();

    const result = buildTurnResult({
      newMessages,
      ...(asksPerson(turnMessages()) ? { awaitingAnswer: true } : undefined),
      userInput,
      toolCalls,
      sandboxRef: wiring.getSandboxRef(),
      piMessages: currentAgentMessages(),
      durationMs: Date.now() - replyStartedAtMs,
      generatedFileCount: generatedFiles.length,
      shouldTrace,
      usage: turnUsage,
      reasoningLevel,
      assistantUserName: bot.name,
      modelId: activeModelId,
      ...(behavior.promptMode === "lead"
        ? { leadReactions: leadReactions(turnMessages()) }
        : undefined),
      ...(behavior.gated
        ? {
            answer:
              readTurnAnswer(turnMessages()) ??
              (behavior.promptMode === "lead" ? "silent" : "missing"),
            // The dispatch Turn of an Automation run fails without an
            // answer, so the run history shows it.
            missingAnswerError: run.dispatch
              ? "Automation run ended without an answer."
              : undefined,
          }
        : undefined),
    });
    return {
      status: "completed",
      result,
    };
  } catch (error) {
    if (
      error instanceof AssistantMessageDeliveryError &&
      !(error.originalError instanceof RetryableDeliveryError)
    ) {
      throw error.originalError;
    }
    const runError =
      error instanceof AssistantMessageDeliveryError
        ? error.originalError
        : error;
    if (isTurnInputCommitLostError(runError)) {
      throw runError;
    }
    if (
      runError instanceof AuthPausePersistenceError ||
      isTurnExecutionLimitExceededError(runError)
    ) {
      throw runError;
    }
    if (resume && runError instanceof AuthorizationPauseError) {
      return await resume.parkForAuth(runError, turnUsage);
    }
    if (resume?.timedOut && acceptedToolFreeAssistant && agent) {
      await requireThreadLease("save");
      await recordActiveMcpProviders();
      const piMessages = readAgentHistory(agent.state.messages);
      return {
        status: "completed",
        result: buildTurnResult({
          newMessages: piMessages.slice(resume.beforeMessageCount),
          ...(asksPerson(resume.turnMessages(piMessages))
            ? { awaitingAnswer: true }
            : undefined),
          userInput,
          toolCalls,
          sandboxRef: getSandboxRef?.() ?? lastKnownSandboxRef,
          piMessages,
          durationMs: Date.now() - replyStartedAtMs,
          generatedFileCount: generatedFiles.length,
          shouldTrace,
          usage: turnUsage,
          reasoningLevel,
          assistantUserName: bot.name,
          modelId: activeModelId,
        }),
      };
    }
    if (resume) {
      const outcome = await resume.translateSuspension({
        currentUsage: turnUsage,
        error: runError,
        retryable:
          resume.inputCommitted &&
          !acceptedToolFreeAssistant &&
          !findInErrorChain(
            runError,
            (candidate) => candidate instanceof ProviderError,
          ) &&
          isRetryableSandboxFailure(app, runError),
      });
      if (outcome) {
        return outcome;
      }
    }

    if (error instanceof AssistantMessageDeliveryError) {
      throw error.originalError;
    }

    if (isProviderRetryError(error)) {
      throw error;
    }
    if (isTurnInputCommitLostError(error)) {
      throw error;
    }
    if (error instanceof AuthorizationFlowDisabledError) {
      throw error;
    }
    if (durability.onInputCommitted && !resume?.inputCommitted) {
      throw error;
    }
    const message = error instanceof Error ? error.message : String(error);
    return {
      status: "completed",
      result: {
        text: "",
        sandboxRef: lastKnownSandboxRef,
        diagnostics: {
          outcome: "provider_error",
          modelId: activeModelId,
          assistantMessageCount: 0,
          reasoningLevel,
          toolCalls: [],
          toolResultCount: 0,
          toolErrorCount: 0,
          usedPrimaryText: false,
          durationMs: Date.now() - replyStartedAtMs,
          errorMessage: message,
          providerError: error,
        },
      },
    };
  } finally {
    await preAgentSetup;
    await closeTools?.();
  }
}
