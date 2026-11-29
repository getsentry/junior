// Action review of a core Turn's tool calls: main's Guardian, with the facts
// of the step's Turn. Each step builds its review from the Turn's stored
// inputs and history, so a rejection that one step saved reaches the next.
import { asc, eq } from "drizzle-orm";
import {
  EMPTY_USER_INTENT,
  requesterIntentParts,
} from "@/chat/agent/user-intent";
import { readRootConversation } from "@/chat/child-agents/root-conversation";
import { recordGuardianActionReviewed } from "@/chat/conversations/projection";
import { instructionProvenanceFor } from "@/chat/conversations/provenance";
import { completeObject } from "@/chat/core-model";
import { credentialContextForActor } from "@/chat/credentials/context";
import { createCurrentGuardian } from "@/chat/guardian/current";
import { buildToolActionEvidence } from "@/chat/guardian/evidence";
import {
  createToolActionReview,
  type ToolActionReview,
  type ToolActionReviewUnavailableError,
} from "@/chat/guardian/gate";
import { restoreToolActionRejections } from "@/chat/guardian/history";
import { guardianPluginFacts } from "@/chat/guardian/policy";
import { createGuardianActionReviewer } from "@/chat/guardian/reviewer";
import { logException } from "@/chat/logging";
import {
  findProviderError,
  getProviderErrorAttributes,
} from "@/chat/services/provider-error";
import type { EngineContext } from "@/core/engine-context";
import { loadTurnAgentHistory } from "@/core/history/read";
import { TurnFailedError } from "@/core/turn/failure";
import type { ClaimedTurn, TurnFailure } from "@/core/turn/state";
import { juniorTurnInbox } from "@/db/schema";
import { turnInputPayloadSchema } from "./input-payload";
import {
  isInstructionInput,
  readTurnDestination,
  type TurnContextDeps,
} from "./turn-context";

// Every input of the Turn with its Source, oldest first, as core orders the
// Turn's inputs.
async function findSourcedTurnInputs(
  { executor }: Pick<EngineContext, "executor">,
  turnId: string,
) {
  const rows = await executor
    .db()
    .select({
      payload: juniorTurnInbox.payload,
      source: juniorTurnInbox.source,
    })
    .from(juniorTurnInbox)
    .where(eq(juniorTurnInbox.turnId, turnId))
    .orderBy(asc(juniorTurnInbox.sentAt), asc(juniorTurnInbox.createdAt));
  return rows.map(({ payload, source }) => ({
    payload: turnInputPayloadSchema.parse(payload),
    source,
  }));
}

// Ends the Turn as failed, as main ends a run whose review cannot run: main
// stores it as a failed model execution with the provider error's kind, and
// reports it under the same event name.
function failTurn(turnId: string, error: ToolActionReviewUnavailableError) {
  const providerError = findProviderError(error);
  const failureReason = providerError?.kind ?? "unknown";
  const eventId = logException(error, "agent.turn.provider_error", {
    ...(providerError ? getProviderErrorAttributes(providerError) : undefined),
    "app.ai.failure_reason": failureReason,
    "app.turn.id": turnId,
  });
  const failure: TurnFailure = {
    failureCode: "model_execution_failed",
    failureReason,
    ...(eventId ? { eventId } : undefined),
  };
  const failed = new TurnFailedError(error.message, failure);
  // Keeps the review's error, and the provider error behind it, in the chain.
  failed.cause = error;
  throw failed;
}

/**
 * Builds the action review of one step of a core Turn. Its Actor is the
 * newest instruction input's, so an Event carried into a person's Turn is
 * evidence and not the requester. A review that cannot run ends the Turn.
 */
export async function createTurnToolReview(
  { executor, app }: TurnContextDeps,
  turn: Pick<ClaimedTurn, "turnId" | "conversationId">,
): Promise<ToolActionReview> {
  const [inputs, turnMessages, { destination }] = await Promise.all([
    findSourcedTurnInputs({ executor }, turn.turnId),
    loadTurnAgentHistory({ executor }, turn.turnId),
    readTurnDestination({ executor }, turn),
  ]);
  const acting =
    inputs.filter(({ source }) => isInstructionInput(source)).at(-1) ??
    inputs.at(-1);
  if (!acting) {
    throw new Error(`Turn ${turn.turnId} has no inputs`);
  }
  const { actor } = acting.payload;
  const userIntent =
    requesterIntentParts(
      inputs.map(({ payload }) => ({
        text: payload.runtimeInput?.text ?? payload.text,
        provenance: instructionProvenanceFor(payload.actor),
      })),
      actor,
    ).join("\n\n") || EMPTY_USER_INTENT;
  const reviewer = createGuardianActionReviewer({
    completeObject,
    destinationFacts: guardianPluginFacts(
      app.catalog.getProviders().map(({ manifest }) => manifest),
    ),
    modelId: app.config.bot.guardianModelId,
  });
  return createToolActionReview({
    context: {
      actor,
      conversationId: turn.conversationId,
      credentialContext: credentialContextForActor(actor),
      destination,
      source: acting.source,
      userIntent: () => userIntent,
      evidence: () => buildToolActionEvidence(turnMessages),
      // A system Actor, such as an Event's, is not the author of the
      // person's messages, so it reads none of them, as on main.
      ...(actor.platform !== "system"
        ? {
            rootConversation: () =>
              readRootConversation({
                actor,
                conversationId: turn.conversationId,
              }),
          }
        : undefined),
    },
    onDecision: ({ toolCallId, toolName, decision }) =>
      recordGuardianActionReviewed({
        conversationId: turn.conversationId,
        turnId: turn.turnId,
        toolCallId,
        toolName,
        costUsd: decision.costUsd,
        decision: decision.decision,
        rule: decision.rule,
        reason: decision.reason,
      }),
    onFatal: (error) => failTurn(turn.turnId, error),
    priorRejections: restoreToolActionRejections(turnMessages),
    guardian: (batch) => createCurrentGuardian(reviewer, batch),
  });
}
