import type { TurnWatch } from "@/chat/events/watch-creator";
import type { AppContext } from "@/app/context-types";
import type { Destination, Source } from "@sentry/junior-plugin-api";
import type { PiMessage } from "@/core/model/pi-messages";
import type { ThreadMessageProvenance } from "@/threads/provenance";
import {
  CooperativeTurnYieldError,
  TurnInputCommitLostError,
} from "@/chat/runtime/turn";
import type { AgentRunOutcome } from "@/chat/runtime/agent-run-outcome";
import type { Actor } from "@/chat/actor";
import type { CredentialSubject } from "@/chat/credentials/context";
import {
  continuableMessages,
  saveTurnCheckpoint,
  type AgentTurnSurface,
  type TurnCheckpoint,
} from "@/chat/task-execution/checkpoint";
import {
  AuthPausePersistenceError,
  type AuthorizationPauseError,
} from "@/chat/services/auth-pause";
import {
  hasAgentTurnUsage,
  type AgentTurnUsage,
  extractGenAiUsageSummary,
} from "@/usage";
import { logWarn } from "@/chat/logging";
import {
  isAssistantMessage,
  isContinuablePiBoundary,
} from "@/chat/pi/transcript";
import {
  RetryableDeliveryError,
  type AgentDurability,
} from "@/chat/agent/types";
import {
  TurnSliceLimitExceededError,
  isTurnExecutionLimitExceededError,
} from "@/chat/services/turn-limit";
import type { PluginTurnContext } from "@/chat/plugins/prompt";
import type { TurnStart } from "@/threads/turn-lifecycle";
import { isTurnMessage } from "@/chat/task-execution/turn-membership";

interface ResumeStateArgs {
  channelName?: string | undefined;
  credentialSubject?: CredentialSubject;
  watch?: TurnWatch;
  destination: Destination;
  dispatchId?: string;
  durability: AgentDurability;
  recordActiveMcpProviders: () => Promise<void>;
  actor?: Actor | undefined;
  runSource: Source;
  conversationId: string;
  turnId: string;
  checkpoint: TurnCheckpoint;
  startedAtMs: number;
  surface: AgentTurnSurface;
  turnStart?: TurnStart | undefined;
  historySeqs: readonly number[];
  maxSlicesPerTurn: number;
}

type AuthPauseOutcome = Extract<AgentRunOutcome, { status: "awaiting_auth" }>;

function extractSliceUsage(
  messages: PiMessage[],
  beforeMessageCount: number,
): AgentTurnUsage | undefined {
  const usage = extractGenAiUsageSummary(
    ...messages.slice(beforeMessageCount).filter(isAssistantMessage),
  );
  return hasAgentTurnUsage(usage) ? usage : undefined;
}

function boundaryKey(messages: PiMessage[]): string {
  return messages
    .map((message) => {
      const record = message as {
        role?: unknown;
        timestamp?: unknown;
        toolCallId?: unknown;
        content?: unknown;
      };
      const content =
        typeof record.content === "string"
          ? record.content
          : JSON.stringify(record.content ?? null);
      return [
        String(record.role ?? ""),
        String(record.timestamp ?? ""),
        String(record.toolCallId ?? ""),
        content,
      ].join("\u0001");
    })
    .join("\u0002");
}

export function createResumeState(
  app: Pick<AppContext, "sql" | "state" | "stores">,
  args: ResumeStateArgs,
) {
  let beforeMessageCount = 0;
  let inputCommitted = false;
  let latestSafeBoundaryMessages: PiMessage[] = [];
  let timedOut = false;
  let resumeMessages: PiMessage[] = [];
  let yieldPrepared = false;
  let pausedBeforePrompt = false;
  let promptMessageCount: number | undefined;
  let promptSaved = false;
  let turnContexts: PluginTurnContext[] = [];
  let committedSeqs: readonly number[] = args.checkpoint.resumed
    ? args.checkpoint.record.piMessageSeqs
    : args.historySeqs;
  let cumulativeToolCallCount =
    args.checkpoint.record?.cumulativeToolCallCount ?? 0;
  let turnLimitWrappedUp = args.checkpoint.record?.turnLimitWrappedUp ?? false;
  let advancedPastResume = !args.checkpoint.resumed;
  let resumedBoundaryKey = "";

  if (args.checkpoint.resumed && args.checkpoint.record.piMessages.length) {
    const prior = args.checkpoint.record;
    latestSafeBoundaryMessages = [...prior.piMessages];
    resumeMessages = [...prior.piMessages];
    resumedBoundaryKey = boundaryKey(
      continuableMessages(prior.piMessages, prior.piMessages),
    );
  }

  const currentSliceId = args.checkpoint.sliceId;
  const durationMs = () => Date.now() - args.startedAtMs;

  const holdsPrompt = (messages: readonly PiMessage[]) =>
    promptSaved ||
    (promptMessageCount !== undefined && messages.length >= promptMessageCount);
  const writeBase = (messages: readonly PiMessage[]) => ({
    conversationId: args.conversationId,
    turnId: args.turnId,
    channelName: args.channelName,
    credentialSubject: args.credentialSubject,
    watch: args.watch,
    cumulativeToolCallCount,
    ...(turnLimitWrappedUp ? { turnLimitWrappedUp } : undefined),
    ...(holdsPrompt(messages) ? { promptSaved: true } : undefined),
    destination: args.destination,
    dispatchId: args.dispatchId,
    source: args.runSource,
    actor: args.actor,
    surface: args.surface,
  });

  return {
    get inputCommitted(): boolean {
      return inputCommitted;
    },
    get beforeMessageCount(): number {
      return beforeMessageCount;
    },
    get timedOut(): boolean {
      return timedOut;
    },
    isTurnMessageAt(messages: readonly PiMessage[], index: number): boolean {
      const message = messages[index];
      if (!message || message.role === "system") {
        return false;
      }
      const seq = committedSeqs[index];
      if (seq === undefined) {
        return true;
      }
      return (
        args.turnStart !== undefined &&
        isTurnMessage(args.turnStart, seq, message)
      );
    },
    turnMessages(messages: readonly PiMessage[]): PiMessage[] {
      return messages.filter((_, index) =>
        this.isTurnMessageAt(messages, index),
      );
    },
    markPromptAdded(messageCount: number): void {
      promptMessageCount = messageCount;
    },
    setBeforeMessageCount(count: number): void {
      beforeMessageCount = count;
    },
    get priorSliceUsage(): AgentTurnUsage | undefined {
      return args.checkpoint.record?.cumulativeUsage;
    },
    get turnLimitWrappedUp(): boolean {
      return turnLimitWrappedUp;
    },
    markTurnLimitWrappedUp(): void {
      turnLimitWrappedUp = true;
    },
    countToolCall(): number {
      cumulativeToolCallCount += 1;
      return cumulativeToolCallCount;
    },
    setTurnContexts(contexts: PluginTurnContext[]): void {
      turnContexts = contexts;
    },
    adoptReplacement(messages: PiMessage[], seqs: readonly number[]): void {
      committedSeqs = seqs;
      this.adoptCommittedBoundary(messages);
      if (promptMessageCount !== undefined) {
        promptMessageCount = messages.length;
      }
    },
    adoptCommittedBoundary(messages: PiMessage[]): void {
      latestSafeBoundaryMessages = [...messages];
      resumeMessages = [...messages];
    },
    captureResumeSnapshot(messages: PiMessage[]): void {
      if (yieldPrepared) {
        return;
      }
      resumeMessages = [...messages];
    },
    captureHistoryBeforePrompt(messages: PiMessage[]): void {
      resumeMessages = [...messages];
      pausedBeforePrompt = true;
    },
    getResumeSnapshot(currentMessages: PiMessage[]): PiMessage[] {
      return latestSafeBoundaryMessages.length > currentMessages.length
        ? [...latestSafeBoundaryMessages]
        : [...currentMessages];
    },
    markTimedOut(): void {
      timedOut = true;
    },
    async commitInput(): Promise<void> {
      if (inputCommitted) {
        return;
      }
      await args.durability.onInputCommitted?.();
      inputCommitted = true;
    },
    async persistSafeBoundary(
      messages: PiMessage[],
      trailingMessageProvenance?: ThreadMessageProvenance[],
    ): Promise<boolean> {
      const saved = await saveTurnCheckpoint(app, {
        mode: "running",
        ...writeBase(messages),
        sliceId: currentSliceId,
        messages,
        trailingMessageProvenance,
        turnContexts: turnContexts.length > 0 ? turnContexts : undefined,
      });
      if (!saved) {
        return false;
      }
      promptSaved = holdsPrompt(messages);
      committedSeqs = saved.piMessageSeqs;
      latestSafeBoundaryMessages = [...messages];
      const persistedKey = boundaryKey(continuableMessages(messages, messages));
      if (
        resumedBoundaryKey.length === 0 ||
        persistedKey !== resumedBoundaryKey
      ) {
        advancedPastResume = true;
      }
      return true;
    },
    async requireDurableInputCheckpoint(
      messages: PiMessage[],
      trailingMessageProvenance?: ThreadMessageProvenance[],
    ): Promise<boolean> {
      const persisted = await this.persistSafeBoundary(
        messages,
        trailingMessageProvenance,
      );
      if (!persisted && args.durability.onInputCommitted) {
        throw new TurnInputCommitLostError(
          `Durable turn input could not be checkpointed for conversation=${args.conversationId} turn=${args.turnId}`,
        );
      }
      return persisted;
    },
    prepareYieldIfDue(
      currentMessages: PiMessage[],
    ): CooperativeTurnYieldError | undefined {
      if (!args.durability.shouldYield?.()) {
        return undefined;
      }
      const next = this.getResumeSnapshot(currentMessages);
      if (!isContinuablePiBoundary(next)) {
        return undefined;
      }
      resumeMessages = next;
      yieldPrepared = true;
      return new CooperativeTurnYieldError(
        `Agent turn yielded at a safe boundary after ${durationMs()}ms`,
      );
    },
    async parkForAuth(
      pause: AuthorizationPauseError,
      currentUsage?: AgentTurnUsage,
    ): Promise<AuthPauseOutcome> {
      const usage =
        currentUsage ??
        (resumeMessages.length > 0
          ? extractSliceUsage(resumeMessages, beforeMessageCount)
          : undefined);
      try {
        await args.recordActiveMcpProviders();
        const record = await saveTurnCheckpoint(app, {
          mode: "paused",
          reason: "auth",
          ...writeBase(resumeMessages),
          sliceId: currentSliceId,
          maxSlicesPerTurn: args.maxSlicesPerTurn,
          durationMs: durationMs(),
          usage,
          messages: resumeMessages,
          beforePrompt: pausedBeforePrompt,
          errorMessage: pause.message,
        });
        if (!record) {
          throw new AuthPausePersistenceError(args.conversationId, args.turnId);
        }
        return {
          status: "awaiting_auth",
          providerDisplayName: pause.providerDisplayName,
          ...(pause.requestText
            ? { requestText: pause.requestText }
            : undefined),
          ...(usage ? { usage } : undefined),
        };
      } catch (error) {
        if (
          error instanceof AuthPausePersistenceError ||
          isTurnExecutionLimitExceededError(error)
        ) {
          throw error;
        }
        throw new AuthPausePersistenceError(
          args.conversationId,
          args.turnId,
          error,
        );
      }
    },
    async translateSuspension(ending: {
      currentUsage?: AgentTurnUsage | undefined;
      error: unknown;
      retryable?: boolean;
    }): Promise<AgentRunOutcome | undefined> {
      const { error } = ending;
      const reason =
        error instanceof CooperativeTurnYieldError
          ? "yield"
          : ending.retryable || error instanceof RetryableDeliveryError
            ? "retry"
            : timedOut
              ? "timeout"
              : undefined;
      if (!reason) {
        return undefined;
      }

      if (reason === "retry") {
        resumeMessages = [...latestSafeBoundaryMessages];
      }

      const parkMessages =
        reason === "yield"
          ? [...resumeMessages]
          : continuableMessages(resumeMessages, latestSafeBoundaryMessages);
      const parkKey = boundaryKey(parkMessages);
      if (
        reason !== "timeout" &&
        !advancedPastResume &&
        resumedBoundaryKey.length > 0 &&
        parkKey === resumedBoundaryKey
      ) {
        logWarn("agent.turn.no_progress.failed", {
          "app.ai.resume_conversation_id": args.conversationId,
          "app.ai.resume_session_id": args.turnId,
          "app.ai.resume_slice_id": currentSliceId,
          "app.ai.resume_reason": reason,
        });
        await saveTurnCheckpoint(app, {
          mode: "failed",
          ...writeBase(parkMessages),
          sliceId: currentSliceId,
          durationMs: durationMs(),
          messages: parkMessages,
          errorMessage:
            "Turn made no progress: continue parked at the same boundary",
        });
        throw new Error(
          `Turn made no progress for conversation=${args.conversationId} turn=${args.turnId}`,
        );
      }

      const usage =
        ending.currentUsage ??
        extractSliceUsage(parkMessages, beforeMessageCount);
      await args.recordActiveMcpProviders();
      const record = await saveTurnCheckpoint(app, {
        mode: "paused",
        reason,
        ...writeBase(parkMessages),
        sliceId: currentSliceId,
        maxSlicesPerTurn: args.maxSlicesPerTurn,
        durationMs: durationMs(),
        usage,
        messages: parkMessages,
        errorMessage: error instanceof Error ? error.message : String(error),
      });
      if (!record) {
        throw new Error(
          `Failed to persist continuation for conversation=${args.conversationId} turn=${args.turnId}`,
        );
      }
      if (record.state === "paused") {
        return {
          status: "suspended",
          reason,
          resumeVersion: record.version,
          ...(usage ? { usage } : undefined),
        };
      }
      throw new TurnSliceLimitExceededError(args.maxSlicesPerTurn);
    },
  };
}

export type ResumeState = ReturnType<typeof createResumeState>;
