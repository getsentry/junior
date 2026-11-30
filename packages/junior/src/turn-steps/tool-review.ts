import { getAppContext } from "@/app/context";
// Action review of a core Turn's tool calls: main's Guardian, with the facts
// of the step's Turn. Each step builds its review from the Turn's stored
// inputs and history, so a rejection that one step saved reaches the next.
import {
  EMPTY_USER_INTENT,
  requesterIntentParts,
} from "@/chat/agent/user-intent";
import { selectedGuardian } from "@/chat/agent/tools";
import { readRootConversation } from "@/chat/child-agents/root-conversation";
import { recordGuardianActionReviewed } from "@/chat/conversations/projection";
import { readAncestorAndDescendantIds } from "@/chat/conversations/sql/conversation-tree";
import { instructionProvenanceFor } from "@/chat/conversations/provenance";
import { buildToolActionEvidence } from "@/chat/guardian/evidence";
import {
  createToolActionReview,
  type ToolActionReview,
  type ToolActionReviewUnavailableError,
} from "@/chat/guardian/gate";
import { restoreToolActionRejections } from "@/chat/guardian/history";
import { logException } from "@/chat/logging";
import {
  findProviderError,
  getProviderErrorAttributes,
} from "@/chat/services/provider-error";
import { loadTurnAgentHistory } from "@/core/history/read";
import { TurnFailedError } from "@/core/turn/failure";
import type { ClaimedTurn, TurnFailure } from "@/core/turn/state";
import { getWorkspace } from "@/chat/workspaces/store";
import type { TurnRequester } from "./requester";
import { readTurnConversation } from "./turn-behavior";
import { readTurnDestination, type TurnContextDeps } from "./turn-context";

// Ends the Turn as failed, as main ends a run whose review cannot run: a
// failed model execution, reported under main's event name with the provider
// error's kind. The stored reason names the review, so the failure notice
// says which step failed, as main's does.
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
    failureReason: "action_review_unavailable",
    ...(eventId ? { eventId } : undefined),
  };
  const failed = new TurnFailedError(error.message, failure);
  // Keeps the review's error, and the provider error behind it, in the chain.
  failed.cause = error;
  throw failed;
}

/**
 * Builds the action review of one step of a core Turn, for the Turn's
 * requester. A review that cannot run ends the Turn. `activeWorkspaceId`
 * gives the step sandbox's Workspace, read when an action needs review.
 */
export async function createTurnToolReview(
  { executor, app }: TurnContextDeps,
  turn: Pick<ClaimedTurn, "turnId" | "conversationId">,
  { inputs, requester, credentialContext, watch }: TurnRequester,
  activeWorkspaceId: () => string | undefined,
): Promise<ToolActionReview> {
  const [turnMessages, { destination }, { behavior }] = await Promise.all([
    loadTurnAgentHistory({ executor }, turn.turnId),
    readTurnDestination({ executor }, turn),
    readTurnConversation({ executor }, turn, requester),
  ]);
  const agentGuardian = app.config.experimental["guardian-agent"] === true;
  const agentWatch = agentGuardian ? watch : undefined;
  const { actor } = requester.payload;
  const userIntent =
    requesterIntentParts(
      inputs.map(({ payload }) => ({
        text: payload.runtimeInput?.text ?? payload.text,
        provenance: instructionProvenanceFor(payload.actor),
      })),
      actor,
    ).join("\n\n") || EMPTY_USER_INTENT;

  return createToolActionReview({
    context: {
      actor,
      conversationId: turn.conversationId,
      conversationIds: async () =>
        await readAncestorAndDescendantIds(executor.db(), turn.conversationId),
      plugins: { registrations: app.plugins, catalog: app.catalog },
      credentialContext,
      destination,
      lead: behavior.promptMode === "lead",
      source: requester.source,
      userIntent: () => userIntent,
      evidence: () => buildToolActionEvidence(turnMessages),
      // As on main, the requester's earlier messages can authorize. A
      // system Actor, such as an Event's, wrote none of them, so an Event
      // Turn reads them only for the agent Guardian, as its Watch creator's.
      // A brief that set the Watch is the creator's instruction, so the read
      // labels it as one.
      ...(actor.platform !== "system" || agentWatch
        ? {
            rootConversation: () =>
              readRootConversation(app, {
                actor:
                  actor.platform !== "system"
                    ? actor
                    : agentWatch?.creator.brief
                      ? undefined
                      : agentWatch?.creator.actor,
                conversationId: turn.conversationId,
              }),
          }
        : undefined),
      ...(agentWatch ? { watch: agentWatch } : undefined),
      // Only the agent Guardian reviews shell commands, as on main.
      ...(agentGuardian
        ? {
            agentReviews: true,
            workspaceRepos: async () => {
              const id = activeWorkspaceId();
              return id
                ? ((await getWorkspace(getAppContext(), executor.db(), id))
                    ?.repos ?? [])
                : [];
            },
          }
        : undefined),
    },
    onDecision: ({ toolCallId, toolName, decision }) =>
      recordGuardianActionReviewed(app, {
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
    guardian: selectedGuardian(app, agentGuardian),
  });
}
