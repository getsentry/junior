// Action review of a core Turn's tool calls: main's Guardian, with the facts
// of the step's Turn. Each step builds its review from the Turn's stored
// inputs and history, so a rejection that one step saved reaches the next.
import { and, eq, gte, sql } from "drizzle-orm";
import * as z from "zod";
import {
  EMPTY_USER_INTENT,
  requesterIntentParts,
} from "@/chat/agent/user-intent";
import { selectedGuardian } from "@/chat/agent/tools";
import { toolInvocationDestination } from "@/chat/agent/types";
import { readRootConversation } from "@/chat/child-agents/root-conversation";
import { recordGuardianActionReviewed } from "@/chat/conversations/projection";
import { readAncestorAndDescendantIds } from "@/chat/conversations/sql/conversation-tree";
import { buildToolActionEvidence } from "@/chat/guardian/evidence";
import {
  createToolActionReview,
  type ToolActionReview,
  type ToolActionReviewUnavailableError,
} from "@/chat/guardian/gate";
import { restoreToolActionRejections } from "@/chat/guardian/history";
import {
  countToolActionRejections,
  type ToolActionRejectionCounts,
} from "@/chat/guardian/rejection-counts";
import { logException } from "@/chat/logging";
import {
  findProviderError,
  getProviderErrorAttributes,
} from "@/chat/services/provider-error";
import { loadTurnAgentHistory } from "@/core/history/read";
import { TurnFailedError } from "@/core/turn/failure";
import type { ToolsWake } from "@/core/tool";
import type { ClaimedTurn, TurnFailure } from "@/core/turn/state";
import { getWorkspace } from "@/chat/workspaces/store";
import { codeModeAttemptId } from "@/chat/codemode/result";
import { juniorConversationEvents } from "@/db/schema";
import { inputProvenance, type TurnRequester } from "./requester";
import { readTurnConversation } from "./turn-behavior";
import { readTurnDestination, type TurnContextDeps } from "./turn-context";

// Ends the Turn as failed, reported under main's event name with the provider
// error's kind. The stored reason names the review, and the end reason is
// the kind, so the failure notice words both as main's does.
function failTurn(turnId: string, error: ToolActionReviewUnavailableError) {
  const providerError = findProviderError(error);
  const failureReason = providerError?.kind ?? "unknown";
  const eventId = logException(error, "agent.turn.provider_error", {
    ...(providerError ? getProviderErrorAttributes(providerError) : undefined),
    "app.ai.failure_reason": failureReason,
    "app.turn.id": turnId,
  });
  const failure: TurnFailure = {
    failureCode: "step_failed",
    failureReason: "action_review_unavailable",
    ...(eventId ? { eventId } : undefined),
  };
  const failed = new TurnFailedError(failureReason, failure);
  // Keeps the review's error, and the provider error behind it, in the chain.
  failed.cause = error;
  throw failed;
}

const reviewedSchema = z.object({
  toolCallId: z.string().min(1),
  decision: z.enum(["allow", "ask", "deny"]),
});

// Main counts rejections across the steps of one run, and a resume after a
// sign-in or a time limit runs a new gate (`chat/agent/index.ts:763`). A
// core step builds a new review, so it counts the Turn's recorded decisions
// of its own wake: a resume, or a retry after backoff, is a new wake.
async function readRejectionCounts(
  { executor }: Pick<TurnContextDeps, "executor">,
  turn: Pick<ClaimedTurn, "turnId" | "conversationId">,
  { startSeq }: Pick<ToolsWake, "startSeq">,
): Promise<ToolActionRejectionCounts> {
  const rows = await executor
    .db()
    .select({ payload: juniorConversationEvents.payload })
    .from(juniorConversationEvents)
    .where(
      and(
        eq(juniorConversationEvents.conversationId, turn.conversationId),
        gte(juniorConversationEvents.seq, startSeq),
        eq(juniorConversationEvents.type, "guardian_action_reviewed"),
        sql`${juniorConversationEvents.payload}->>'turnId' = ${turn.turnId}`,
      ),
    )
    .orderBy(juniorConversationEvents.seq);
  return countToolActionRejections(
    rows.map(({ payload }) => {
      const { toolCallId, decision } = reviewedSchema.parse(payload);
      return { attemptId: codeModeAttemptId(toolCallId), decision };
    }),
  );
}

/**
 * Builds the action review of one step of a core Turn, for the Turn's
 * requester. A review that cannot run ends the Turn. It counts rejections
 * from the start of `wake`, and its evidence is the wake's agent history.
 * `activeWorkspaceId` gives the step sandbox's Workspace, read when an
 * action needs review.
 */
export async function createTurnToolReview(
  { executor, app }: TurnContextDeps,
  turn: Pick<ClaimedTurn, "turnId" | "conversationId">,
  wake: ToolsWake,
  { inputs, requester, credentialContext, watch }: TurnRequester,
  activeWorkspaceId: () => string | undefined,
): Promise<ToolActionReview> {
  const [turnMessages, { destination }, { behavior }, rejectionCounts] =
    await Promise.all([
      loadTurnAgentHistory({ executor }, turn.turnId),
      readTurnDestination({ executor }, turn),
      readTurnConversation({ executor }, turn, requester),
      readRejectionCounts({ executor }, turn, wake),
    ]);
  const agentGuardian = app.config.experimental["guardian-agent"] === true;
  const agentWatch = agentGuardian ? watch : undefined;
  const { actor } = requester.payload;
  // As on main, a parent agent's task has no requester Actor.
  const requesterActor = inputProvenance(requester).actor;
  const userIntent =
    requesterIntentParts(
      inputs.map((input) => ({
        text: input.payload.runtimeInput?.text ?? input.payload.text,
        provenance: inputProvenance(input),
      })),
      requesterActor,
    ).join("\n\n") || EMPTY_USER_INTENT;

  return createToolActionReview({
    context: {
      app,
      actor,
      conversationId: turn.conversationId,
      conversationIds: async () =>
        await readAncestorAndDescendantIds(executor.db(), turn.conversationId),
      plugins: { registrations: app.plugins, catalog: app.catalog },
      credentialContext,
      // As main, the Slack channel, with no thread
      // (`chat/agent/types.ts:530-541`).
      destination: toolInvocationDestination({
        destination,
        toolChannelId:
          destination.platform === "slack" ? destination.channelId : undefined,
      }),
      lead: behavior.promptMode === "lead",
      source: requester.source,
      userIntent: () => userIntent,
      // As main, the whole agent history, earlier Turns included
      // (`chat/agent/tools.ts:597`).
      evidence: () => buildToolActionEvidence(wake.history),
      // As on main, the requester's earlier messages can authorize: a
      // parent agent's tasks when it has none. A system Actor, such as an
      // Event's, wrote none of them, so an Event Turn reads them only for the
      // agent Guardian, as its Watch creator's. A brief that set the Watch is
      // the creator's instruction, so the read labels it as one.
      ...(requesterActor?.platform !== "system" || agentWatch
        ? {
            rootConversation: () =>
              readRootConversation(app, {
                actor:
                  requesterActor?.platform !== "system"
                    ? requesterActor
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
                ? ((await getWorkspace(app, executor.db(), id))?.repos ?? [])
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
    rejectionCounts,
    guardian: selectedGuardian(app, agentGuardian),
  });
}
