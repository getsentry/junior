// The Slack receipts of core Turns. Slack ingress adds the processing
// reaction to a mention before the Turn engine takes it. When the Turn ends,
// this consumer group settles it as main's Slack runtime does: the completed
// reaction after the replies when the model run returned, and otherwise only
// the processing reaction's removal. While the Turn waits, it has none.
import type { JsonObject, ToolCall } from "@earendil-works/pi-ai";
import * as z from "zod";
import type { AppContext } from "@/app/context-types";
import { mapBounded } from "@/chat/fan-out";
import { routeHeldSlackMessages } from "@/chat/ingress/slack-passive-route";
import { logException } from "@/chat/logging";
import {
  settleProcessingReaction,
  shouldKeepProcessingReactionForToolInvocation,
  startProcessingReactionForMessage,
  type ProcessingReactionOutcome,
} from "@/chat/providers/slack/processing-reaction";
import {
  isAssistantMessage,
  isToolResultError,
  isToolResultMessage,
} from "@/chat/pi/transcript";
import type { QueueConsumer } from "@/chat/queue/provider";
import { runWithSlackInstallation } from "@/chat/slack/adapter-context";
import {
  clearTurnStatus,
  slackStatusTarget,
} from "@/chat/providers/slack/turn-status";
import { parseSlackMessageTs } from "@/chat/slack/timestamp";
import { codeModeAttemptId } from "@/chat/codemode/result";
import { toolInvocation } from "@/chat/tool-support/catalog-tool-call";
import type { EngineContext } from "@/core/engine-context";
import type { StepTools, ToolResult } from "@/core/tool";
import { loadTurnAgentHistoryEntries } from "@/core/history/read";
import { readTurnEndedMessages } from "@/core/turn/ended";
import { findTurnInputs, type TurnInputRecord } from "@/core/turn/inbox";
import { findTurn, type ClaimedTurn, type TurnRecord } from "@/core/turn/state";
import { compat__hasFailureNotice } from "@/delivery/compat__turn-ended";
import {
  retryWhileRepliesPending,
  settledTurnReplies,
  TurnRepliesPendingError,
} from "@/delivery/turn-replies";
import { getsFailureNotice } from "@/turn-steps/failure-notice";
import { turnInputPayloadSchema } from "@/turn-steps/input-payload";
import { inputSource } from "@/turn-steps/input-source";
import { endedWithModelRun } from "@/turn-steps/returned-run";
import { findStepRequesterSource } from "@/turn-steps/requester";

type ReceiptApp = Pick<AppContext, "config" | "slackAdapter" | "state">;

/** A Slack message that got the processing reaction at ingress. */
type SlackReceipt = {
  teamId: string;
  channelId: string;
  messageTs: string;
};

/**
 * The queue consumer of the Turn-ended messages for Slack receipts. Once the
 * Turn's replies are sent, it clears the Turn's status and settles the
 * processing reaction of each input that has one. A redelivery does both
 * again, which Slack takes as a no-op, and leaves a later Turn's status.
 */
export function slackReceiptTurnEndedConsumer(
  app: ReceiptApp,
  engineCtx: EngineContext,
): QueueConsumer {
  return retryWhileRepliesPending(
    readTurnEndedMessages(engineCtx, async ({ conversationId, turnId }) => {
      await settleTurnReceipts(app, engineCtx, turnId);
      // As main's worker, the messages that the Turn held get their reply
      // decision after its replies.
      await routeHeldSlackMessages(app, engineCtx, conversationId);
    }),
  );
}

async function settleTurnReceipts(
  app: ReceiptApp,
  engineCtx: EngineContext,
  turnId: string,
): Promise<void> {
  const inputs = await findTurnInputs(engineCtx, turnId);
  const receipts = inputs.flatMap((input) => receiptOf(input) ?? []);
  if (receipts.length === 0 && !slackStatusTarget(inputs)) {
    return;
  }
  const turn = await findTurn(engineCtx, turnId);
  if (!turn) {
    return;
  }
  // As main, the reaction changes after the Turn's replies and notice.
  if (turn.state === "completed") {
    await settledTurnReplies(engineCtx, turnId);
  } else if (
    turn.failureEventId &&
    (await getsFailureNotice(engineCtx, turn))
  ) {
    if (!(await compat__hasFailureNotice(engineCtx, turn))) {
      throw new TurnRepliesPendingError(turnId);
    }
    await settledTurnReplies(engineCtx, turnId);
  }
  // As main, the status clears after the replies, however the Turn ended.
  await clearTurnStatus(app, engineCtx, turn, inputs);
  if (receipts.length === 0) {
    return;
  }
  // As main's `keep()`, however the Turn ended.
  const kept = await keptReceiptKeys(app, engineCtx, turnId);
  await settleSlackReceipts(
    app,
    receipts.filter((receipt) => !kept.has(receiptKey(receipt))),
    receiptOutcome(turn),
  );
}

// Main adds the completed reaction once its model run returns, also when
// the run failed, and only removes the processing reaction when it throws.
function receiptOutcome(
  turn: Pick<TurnRecord, "state" | "failureCode" | "failureReason">,
): ProcessingReactionOutcome {
  return endedWithModelRun(turn) ? "completed" : "stopped";
}

/** Settles each receipt with `outcome`, in its own Slack workspace. */
async function settleSlackReceipts(
  app: ReceiptApp,
  receipts: readonly SlackReceipt[],
  outcome: ProcessingReactionOutcome,
): Promise<void> {
  for (const receipt of receipts) {
    const timestamp = parseSlackMessageTs(receipt.messageTs);
    if (!timestamp) continue;
    // oxlint-disable-next-line no-await-in-loop -- A Turn has few receipts, and Slack rate limits reactions.
    await runWithSlackInstallation(app, {
      adapter: app.slackAdapter(),
      installation: { teamId: receipt.teamId },
      task: () =>
        settleProcessingReaction(app, {
          channelId: receipt.channelId,
          timestamp,
          outcome,
        }),
    });
  }
}

type WatchedTools = Pick<StepTools, "hooks" | "waitBeforeRequest">;

/** The receipts of one step, which the step releases when it ends. */
type StepReceipts = {
  /**
   * Notes a wait before the request, or a call result, that parks the Turn,
   * and keeps a script's own processing reactions in its `codemode` result.
   */
  watch<T extends WatchedTools>(tools: T): T;
  /** Notes a script call that adds the processing reaction. */
  afterScriptCall(call: ToolCall, result: ToolResult): Promise<void>;
  release(): Promise<void>;
};

// A script's `addReaction` calls are in no model reply, so the `codemode`
// result keeps what each one that added the processing emoji gave: the
// message it reacted to, or nothing when it failed.
const SCRIPT_REACTIONS_FIELD = "processingReactions";
const jsonObjectSchema = z.record(z.string(), z.json());
const scriptReactionsSchema = z.object({
  [SCRIPT_REACTIONS_FIELD]: z.array(jsonObjectSchema),
});

/**
 * Shows the processing reaction as main does around a pause. A step that a
 * cleared wait queued adds it again. A step whose call waits removes it, and
 * one that waits before its request completes it, when the step ends. A
 * failure logs.
 */
export async function showStepReceipts(
  app: ReceiptApp,
  engineCtx: Pick<EngineContext, "executor">,
  turn: Pick<ClaimedTurn, "turnId" | "resumedFrom">,
  inputs: readonly Pick<TurnInputRecord, "payload" | "source">[],
): Promise<StepReceipts> {
  const receipts = inputs.flatMap((input) => receiptOf(input) ?? []);
  // As main's `keep()`: the Turn's own reaction stays.
  const unkept = async () => {
    const kept = await keptReceiptKeys(app, engineCtx, turn.turnId);
    return receipts.filter((receipt) => !kept.has(receiptKey(receipt)));
  };
  if (receipts.length > 0 && turn.resumedFrom.length > 0) {
    try {
      await addProcessingReactions(app, await unkept());
    } catch (error) {
      logException(error, "slack.processing.reaction_add.failed");
    }
  }
  // Main settles a pause before its prompt as a run that returned.
  let waited: ProcessingReactionOutcome | undefined;
  // What each `codemode` call's processing reactions gave, by call id.
  const scriptReactions = new Map<string, JsonObject[]>();
  return {
    watch: (tools) => ({
      ...tools,
      waitBeforeRequest: async (signal) => {
        const wait = await tools.waitBeforeRequest(signal);
        if (wait) waited = "completed";
        return wait;
      },
      hooks: {
        ...tools.hooks,
        afterCall: async (input) => {
          const end = tools.hooks?.afterCall
            ? await tools.hooks.afterCall(input)
            : { result: input.result };
          if (end.result.waits) waited = "stopped";
          const reactions = scriptReactions.get(input.call.id);
          if (!reactions) return end;
          const details = jsonObjectSchema.safeParse(end.result.details).data;
          return {
            ...end,
            result: {
              ...end.result,
              details: { ...details, [SCRIPT_REACTIONS_FIELD]: reactions },
            },
          };
        },
      },
    }),
    async afterScriptCall(call, result) {
      if (
        !shouldKeepProcessingReactionForToolInvocation(
          app,
          toolInvocation(call.name, call.arguments),
        )
      ) {
        return;
      }
      const reacted = result.isError
        ? undefined
        : reactionResultSchema.safeParse(result.details).data;
      const codeModeId = codeModeAttemptId(call.id);
      scriptReactions.set(codeModeId, [
        ...(scriptReactions.get(codeModeId) ?? []),
        reacted ?? {},
      ]);
    },
    async release() {
      if (!waited || receipts.length === 0) return;
      try {
        await settleSlackReceipts(app, await unkept(), waited);
      } catch (error) {
        logException(error, "slack.processing.reaction_remove.failed");
      }
    },
  };
}

/** Adds the processing reaction to each receipt, in its own workspace. */
async function addProcessingReactions(
  app: ReceiptApp,
  receipts: readonly SlackReceipt[],
): Promise<void> {
  for (const receipt of receipts) {
    const timestamp = parseSlackMessageTs(receipt.messageTs);
    if (!timestamp) continue;
    // oxlint-disable-next-line no-await-in-loop -- A Turn has few receipts, and Slack rate limits reactions.
    await runWithSlackInstallation(app, {
      adapter: app.slackAdapter(),
      installation: { teamId: receipt.teamId },
      task: () =>
        startProcessingReactionForMessage(app, {
          channelId: receipt.channelId,
          timestamp,
        }),
    });
  }
}

/**
 * Removes the processing reaction of each input that has a receipt, for
 * inputs that no Turn will settle, such as ones a stop drops. A failure is
 * logged, as main's `clearSlackPendingReactions` does, so it fails neither
 * the caller nor the other receipts.
 */
export async function clearSlackReceipts(
  app: ReceiptApp,
  inputs: readonly Pick<TurnInputRecord, "payload" | "source">[],
): Promise<void> {
  const receipts = inputs.flatMap((input) => receiptOf(input) ?? []);
  await mapBounded(receipts, async (receipt) => {
    try {
      await settleSlackReceipts(app, [receipt], "stopped");
    } catch (error) {
      logException(error, "slack.processing.pending_reaction_cleanup.failed", {
        "messaging.message.id": receipt.messageTs,
      });
    }
  });
}

/** The receipt of a Turn input, when Slack ingress added one. */
function receiptOf(
  input: Pick<TurnInputRecord, "payload" | "source">,
): SlackReceipt | undefined {
  const payload = turnInputPayloadSchema.safeParse(input.payload);
  if (!payload.success || !payload.data.slackReceipt) {
    return undefined;
  }
  const source = inputSource(input.source);
  return source.kind === "slack" && source.messageTs
    ? {
        teamId: source.teamId,
        channelId: source.channelId,
        messageTs: source.messageTs,
      }
    : undefined;
}

function receiptKey({
  channelId,
  messageTs,
}: Pick<SlackReceipt, "channelId" | "messageTs">): string {
  return `${channelId}:${messageTs}`;
}

// The message that an `addReaction` result says the tool reacted to.
const reactionResultSchema = z.object({
  channel_id: z.string(),
  message_ts: z.string(),
});

// The receipts whose processing emoji the Turn added itself, as main's
// `keep()` does once `addReaction` with that emoji runs, even when it fails,
// directly or from a script. Only a call with a result ran. A successful
// result names the message; a failed call reacted to the requester of the
// step that ran it.
async function keptReceiptKeys(
  app: Pick<AppContext, "config">,
  engineCtx: Pick<EngineContext, "executor">,
  turnId: string,
): Promise<Set<string>> {
  const history = await loadTurnAgentHistoryEntries(engineCtx, turnId);
  const keepCalls = new Set(
    history.flatMap(({ message }) =>
      isAssistantMessage(message)
        ? message.content.flatMap((part) =>
            part.type === "toolCall" &&
            shouldKeepProcessingReactionForToolInvocation(
              app,
              toolInvocation(part.name, part.arguments),
            )
              ? [part.id]
              : [],
          )
        : [],
    ),
  );
  // Each reaction that ran, with the seq of its result.
  const reactions = history.flatMap(({ message, seq }) => {
    if (!isToolResultMessage(message)) return [];
    if (keepCalls.has(message.toolCallId)) {
      const details = isToolResultError(message) ? undefined : message.details;
      return [{ seq, details }];
    }
    const scripted = scriptReactionsSchema.safeParse(message.details).data;
    return (scripted?.[SCRIPT_REACTIONS_FIELD] ?? []).map((details) => ({
      seq,
      details,
    }));
  });
  const kept = new Set<string>();
  for (const { seq, details } of reactions) {
    const reacted = reactionResultSchema.safeParse(details).data;
    if (reacted) {
      kept.add(
        receiptKey({
          channelId: reacted.channel_id,
          messageTs: reacted.message_ts,
        }),
      );
      continue;
    }
    // oxlint-disable-next-line no-await-in-loop -- A Turn has few reaction calls.
    const source = await findStepRequesterSource(engineCtx, { turnId, seq });
    if (source?.kind === "slack" && source.messageTs) {
      kept.add(
        receiptKey({
          channelId: source.channelId,
          messageTs: source.messageTs,
        }),
      );
    }
  }
  return kept;
}
