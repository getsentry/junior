/**
 * In-memory resume helpers for one execution slice.
 *
 * Durable writes go through `saveTurnCheckpoint` only.
 */
import type { TurnWatch } from "@/chat/events/watch-creator";
import type { AppContext } from "@/app/context-types";
import type { Destination, Source } from "@sentry/junior-plugin-api";
import type { PiMessage } from "@/core/model/pi-messages";
import type { ConversationMessageProvenance } from "@/conversations/provenance";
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
import type { TurnStart } from "@/conversations/turn-lifecycle";
import { isTurnMessage } from "@/chat/task-execution/turn-membership";

interface ResumeStateArgs {
  channelName?: string | undefined;
  credentialSubject?: CredentialSubject;
  /** The Watch that started the Turn, so a resume keeps it. */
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
  /** Event seq of each message of the history that the caller loaded. */
  historySeqs: readonly number[];
  /** Slices one turn may use, from the bot config. */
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

/** Stable fingerprint of a parked boundary. */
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

/** Create resume state for one slice. */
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
  // Length of the slice's messages once it added its prompt. A checkpoint
  // that saves at least that many messages saves the prompt.
  let promptMessageCount: number | undefined;
  let promptSaved = false;
  let turnContexts: PluginTurnContext[] = [];
  // Event seq of each committed agent message, by position. A slice only
  // appends to its messages, so a message past the end is not committed yet:
  // this slice added it. A history replacement brings its own seqs.
  let committedSeqs: readonly number[] = args.checkpoint.resumed
    ? args.checkpoint.record.piMessageSeqs
    : args.historySeqs;
  // Durable across slices and history replacement; not derived from live messages.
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
    /**
     * True when the agent message at `index` belongs to this Turn. Without
     * a `turn_started` event, nothing tells committed messages of this Turn
     * from earlier history, so only the messages that this slice added
     * belong to it.
     */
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
    /** The agent messages that belong to this Turn. */
    turnMessages(messages: readonly PiMessage[]): PiMessage[] {
      return messages.filter((_, index) =>
        this.isTurnMessageAt(messages, index),
      );
    },
    /** Record that the slice's messages hold its prompt at `messageCount`. */
    markPromptAdded(messageCount: number): void {
      promptMessageCount = messageCount;
    },
    setBeforeMessageCount(count: number): void {
      beforeMessageCount = count;
    },
    /** Usage that earlier slices of this turn saved. */
    get priorSliceUsage(): AgentTurnUsage | undefined {
      return args.checkpoint.record?.cumulativeUsage;
    },
    /** True once a step of this turn hit a limit and wrapped up. */
    get turnLimitWrappedUp(): boolean {
      return turnLimitWrappedUp;
    },
    /** Save the wrap-up so later slices stop instead of wrapping up again. */
    markTurnLimitWrappedUp(): void {
      turnLimitWrappedUp = true;
    },
    /** Charge one tool call to the durable turn total and return the total. */
    countToolCall(): number {
      cumulativeToolCallCount += 1;
      return cumulativeToolCallCount;
    },
    setTurnContexts(contexts: PluginTurnContext[]): void {
      turnContexts = contexts;
    },
    /**
     * Use a history replacement that is already committed: its seqs, and its
     * messages as the resume baseline, so a later pause cannot save the
     * history from before it.
     */
    adoptReplacement(messages: PiMessage[], seqs: readonly number[]): void {
      committedSeqs = seqs;
      this.adoptCommittedBoundary(messages);
      // The replacement covers a prompt that the slice already added, also
      // when it is shorter, and later messages extend it.
      if (promptMessageCount !== undefined) {
        promptMessageCount = messages.length;
      }
    },
    /** Use an already committed boundary as the resume baseline. */
    adoptCommittedBoundary(messages: PiMessage[]): void {
      latestSafeBoundaryMessages = [...messages];
      resumeMessages = [...messages];
    },
    captureResumeSnapshot(messages: PiMessage[]): void {
      // A yield keeps the boundary it chose. A hard timeout in the same step
      // sees live history that can end in Pi's aborted message.
      if (yieldPrepared) {
        return;
      }
      resumeMessages = [...messages];
    },
    /**
     * Pause at committed history, before the turn adds its prompt. The tail
     * can be the reply of an earlier turn, so the pause keeps it.
     */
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
      trailingMessageProvenance?: ConversationMessageProvenance[],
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
      // Writing the same boundary does not count as progress.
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
      trailingMessageProvenance?: ConversationMessageProvenance[],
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
      /** The run classified the error as transient. */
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
        // The failed step was never saved; run it again from the last safe
        // boundary.
        resumeMessages = [...latestSafeBoundaryMessages];
      }

      // Compare the boundary we would actually persist (after trim/fallback).
      const parkMessages =
        reason === "yield"
          ? [...resumeMessages]
          : continuableMessages(resumeMessages, latestSafeBoundaryMessages);
      const parkKey = boundaryKey(parkMessages);
      // Soft yield / retry with no new boundary is a stuck loop. Hard timeout
      // may burn a whole slice on one model call without new work; re-park and
      // let the slice limit stop endless slow attempts.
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
