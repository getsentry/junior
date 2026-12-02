// The Slack receipts of core Turns. Slack ingress adds the processing
// reaction to a mention before the Turn engine takes it. When the Turn ends,
// this consumer group settles the reaction, as main's Slack runtime does: a
// completed Turn gets the completed reaction after its replies, and a failed
// or stopped Turn loses the processing reaction.
import * as z from "zod";
import type { AppContext } from "@/app/context-types";
import {
  settleProcessingReaction,
  shouldKeepProcessingReactionForToolInvocation,
  type ProcessingReactionOutcome,
} from "@/chat/providers/slack/processing-reaction";
import { isAssistantMessage } from "@/chat/pi/transcript";
import type { QueueConsumer } from "@/chat/queue/provider";
import { runWithSlackInstallation } from "@/chat/slack/adapter-context";
import { parseSlackMessageTs } from "@/chat/slack/timestamp";
import { EXECUTE_TOOL_NAME } from "@/chat/tool-support/catalog-tool-call";
import type { EngineContext } from "@/core/engine-context";
import { loadTurnAgentHistory } from "@/core/history/read";
import { readTurnEndedMessages } from "@/core/turn/ended";
import { findTurnInputs, type TurnInputRecord } from "@/core/turn/inbox";
import { findTurn } from "@/core/turn/state";
import {
  retryWhileRepliesPending,
  settledTurnReplies,
} from "@/delivery/turn-replies";
import { turnInputPayloadSchema } from "@/turn-steps/input-payload";
import { inputSource } from "@/turn-steps/input-source";

type ReceiptApp = Pick<AppContext, "config" | "slackAdapter" | "state">;

/** A Slack message that got the processing reaction at ingress. */
type SlackReceipt = {
  teamId: string;
  channelId: string;
  messageTs: string;
};

/**
 * The queue consumer of the Turn-ended messages for Slack receipts. It
 * settles the processing reaction of each input of the Turn that has one,
 * once the Turn's replies are sent. A redelivery settles them again, which
 * Slack takes as a no-op.
 */
export function slackReceiptTurnEndedConsumer(
  app: ReceiptApp,
  engineCtx: EngineContext,
): QueueConsumer {
  return retryWhileRepliesPending(
    readTurnEndedMessages(engineCtx, async ({ turnId }) => {
      const receipts = (await findTurnInputs(engineCtx, turnId)).flatMap(
        (input) => receiptOf(input) ?? [],
      );
      if (receipts.length === 0) {
        return;
      }
      const turn = await findTurn(engineCtx, turnId);
      if (!turn) {
        return;
      }
      const completed = turn.state === "completed";
      if (completed) {
        // As main, the completed reaction comes after the Turn's replies.
        await settledTurnReplies(engineCtx, turnId);
      }
      // As main's `keep()`, however the Turn ended.
      if (await keptProcessingReaction(app, engineCtx, turnId)) {
        return;
      }
      await settleSlackReceipts(
        app,
        receipts,
        completed ? "completed" : "stopped",
      );
    }),
  );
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

// True when the Turn added the processing emoji itself, as main's
// `keep()` does when the model calls `addReaction` with it.
async function keptProcessingReaction(
  app: Pick<AppContext, "config">,
  engineCtx: Pick<EngineContext, "executor">,
  turnId: string,
): Promise<boolean> {
  const history = await loadTurnAgentHistory(engineCtx, turnId);
  return history.some(
    (message) =>
      isAssistantMessage(message) &&
      message.content.some(
        (part) =>
          part.type === "toolCall" &&
          shouldKeepProcessingReactionForToolInvocation(
            app,
            toolInvocation(part.name, part.arguments),
          ),
      ),
  );
}

const catalogCallSchema = z.object({
  tool_name: z.string(),
  arguments: z.record(z.string(), z.unknown()).default({}),
});

// The tool that a call runs: an `executeTool` call runs its catalog tool.
function toolInvocation(name: string, args: Record<string, unknown>) {
  const catalog =
    name === EXECUTE_TOOL_NAME ? catalogCallSchema.safeParse(args) : undefined;
  return catalog?.success
    ? { toolName: catalog.data.tool_name, params: catalog.data.arguments }
    : { toolName: name, params: args };
}
