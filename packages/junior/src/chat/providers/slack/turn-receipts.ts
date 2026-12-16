// The Slack receipts of core Turns. Slack ingress adds the processing
// reaction to a mention before the Turn engine takes it. After the Turn, this
// consumer group settles it as main's Slack runtime does: the completed
// reaction after the replies when the model run returned, and otherwise only
// the processing reaction's removal. While the Turn waits, it has none.
import { syncLeadSignals } from "./lead-signals";
import type { JsonObject, ToolCall } from "@earendil-works/pi-ai";
import * as z from "zod";
import type { AppContext } from "@/app/context-types";
import { mapBounded } from "@/fan-out";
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
import type { QueueConsumer } from "@/queue/contract";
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
import { readTurnSettledMessages } from "@/turn-steps/turn-settled";
import { findStepRequesterSource } from "@/turn-steps/requester";

type ReceiptApp = Pick<AppContext, "config" | "slackAdapter" | "state">;

type SlackReceipt = {
  teamId: string;
  channelId: string;
  messageTs: string;
};

export function slackReceiptTurnEndedConsumer(
  app: ReceiptApp,
  engineCtx: EngineContext,
): QueueConsumer {
  return retryWhileRepliesPending(
    readTurnSettledMessages(engineCtx, async ({ conversationId, turnId }) => {
      const lead = await syncLeadSignals(
        { ...app, sql: engineCtx.executor },
        { conversationId, turnId },
      );
      if (!lead) await settleTurnReceipts(app, engineCtx, turnId);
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
  await clearTurnStatus(app, engineCtx, turn, inputs);
  if (receipts.length === 0) {
    return;
  }
  const kept = await keptReceiptKeys(app, engineCtx, turnId);
  await settleSlackReceipts(
    app,
    receipts.filter((receipt) => !kept.has(receiptKey(receipt))),
    receiptOutcome(turn),
  );
}

function receiptOutcome(
  turn: Pick<TurnRecord, "state" | "failureCode" | "failureReason">,
): ProcessingReactionOutcome {
  return endedWithModelRun(turn) ? "completed" : "stopped";
}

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

type StepReceipts = {
  watch<T extends WatchedTools>(tools: T): T;
  afterScriptCall(call: ToolCall, result: ToolResult): Promise<void>;
  release(): Promise<void>;
};

const SCRIPT_REACTIONS_FIELD = "processingReactions";
const jsonObjectSchema = z.record(z.string(), z.json());
const scriptReactionsSchema = z.object({
  [SCRIPT_REACTIONS_FIELD]: z.array(jsonObjectSchema),
});

export async function showStepReceipts(
  app: ReceiptApp,
  engineCtx: Pick<EngineContext, "executor">,
  turn: Pick<ClaimedTurn, "turnId" | "resumedFrom">,
  inputs: readonly Pick<TurnInputRecord, "payload" | "source">[],
): Promise<StepReceipts> {
  const receipts = inputs.flatMap((input) => receiptOf(input) ?? []);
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
  let waited: ProcessingReactionOutcome | undefined;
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

const reactionResultSchema = z.object({
  channel_id: z.string(),
  message_ts: z.string(),
});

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
