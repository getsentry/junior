import { and, eq, gte, sql } from "drizzle-orm";
import * as z from "zod";
import { artifactCommentsInput } from "@/artifacts/comments";
import {
  EMPTY_USER_INTENT,
  requesterIntentParts,
} from "@/chat/agent/user-intent";
import { appGuardian } from "@/chat/agent/tools";
import { readRootThread } from "@/chat/child-agents/root-thread";
import { recordGuardianActionReviewed } from "@/threads/projection";
import { readAncestorAndDescendantIds } from "@/threads/sql/thread-tree";
import { buildToolActionEvidence } from "@/chat/guardian/evidence";
import {
  createToolActionReview,
  type ToolActionReview,
  type ToolActionReviewUnavailableError,
} from "@/chat/guardian/gate";
import {
  countToolActionRejections,
  type ToolActionRejectionCounts,
} from "@/chat/guardian/rejection-counts";
import { logException } from "@/chat/logging";
import {
  findProviderError,
  getProviderErrorAttributes,
} from "@/chat/services/provider-error";
import { TurnFailedError } from "@/core/turn/failure";
import type { ToolsWake } from "@/core/tool";
import type { ClaimedTurn, TurnFailure } from "@/core/turn/state";
import { getWorkspace } from "@/workspaces/store";
import { codeModeAttemptId } from "@/chat/codemode/result";
import { juniorThreadEvents } from "@/db/schema";
import { inputProvenance, type TurnRequester } from "./requester";
import { readTurnThread } from "./turn-behavior";
import type { TurnContextDeps } from "./turn-context";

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
  failed.cause = error;
  throw failed;
}

const reviewedSchema = z.object({
  toolCallId: z.string().min(1),
  decision: z.enum(["allow", "ask", "deny"]),
});

async function readRejectionCounts(
  { executor }: Pick<TurnContextDeps, "executor">,
  turn: Pick<ClaimedTurn, "turnId" | "conversationId">,
  { startSeq }: Pick<ToolsWake, "startSeq">,
): Promise<ToolActionRejectionCounts> {
  const rows = await executor
    .db()
    .select({ payload: juniorThreadEvents.payload })
    .from(juniorThreadEvents)
    .where(
      and(
        eq(juniorThreadEvents.threadId, turn.conversationId),
        gte(juniorThreadEvents.seq, startSeq),
        eq(juniorThreadEvents.type, "guardian_action_reviewed"),
        sql`${juniorThreadEvents.payload}->>'turnId' = ${turn.turnId}`,
      ),
    )
    .orderBy(juniorThreadEvents.seq);
  return countToolActionRejections(
    rows.map(({ payload }) => {
      const { toolCallId, decision } = reviewedSchema.parse(payload);
      return { attemptId: codeModeAttemptId(toolCallId), decision };
    }),
  );
}

export async function createTurnToolReview(
  { executor, app }: TurnContextDeps,
  turn: Pick<ClaimedTurn, "turnId" | "conversationId">,
  wake: ToolsWake,
  { inputs, requester, credentialContext, watch }: TurnRequester,
  activeWorkspaceId: () => string | undefined,
): Promise<ToolActionReview> {
  const [{ behavior, spaceId }, rejectionCounts] = await Promise.all([
    readTurnThread({ executor }, turn, requester),
    readRejectionCounts({ executor }, turn, wake),
  ]);
  const { actor } = requester.payload;
  const requesterActor = inputProvenance(requester).actor;
  const userIntent =
    requesterIntentParts(
      inputs.map((input) => ({
        text: [
          input.payload.runtimeInput?.text ?? input.payload.text,
          input.payload.artifactComments
            ? artifactCommentsInput(input.payload.artifactComments).text
            : "",
        ]
          .filter(Boolean)
          .join("\n\n"),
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
      lead: behavior.promptMode === "lead" && Boolean(spaceId),
      source: requester.source,
      userIntent: () => userIntent,
      evidence: () => buildToolActionEvidence(wake.history),
      ...(requesterActor?.platform !== "system" || watch
        ? {
            rootConversation: () =>
              readRootThread(app, {
                actor:
                  requesterActor?.platform !== "system"
                    ? requesterActor
                    : watch?.creator.brief
                      ? undefined
                      : watch?.creator.actor,
                conversationId: turn.conversationId,
              }),
          }
        : undefined),
      ...(watch ? { watch } : undefined),
      workspaceRepos: async () => {
        const id = activeWorkspaceId();
        return id
          ? ((await getWorkspace(app, executor.db(), id))?.repos ?? [])
          : [];
      },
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
    rejectionCounts,
    guardian: appGuardian(app),
  });
}
