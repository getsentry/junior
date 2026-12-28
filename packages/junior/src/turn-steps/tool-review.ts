import { and, eq, gte, sql } from "drizzle-orm";
import * as z from "zod";
import { artifactCommentsInput } from "@/turn-steps/artifact-comments";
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
} from "@/chat/guardian/gate";
import { type ToolActionReviewUnavailableError } from "@/chat/guardian/errors";
import {
  countToolActionRejections,
  type ToolActionRejectionCounts,
} from "@/chat/guardian/rejection-counts";
import { logException } from "@/chat/logging";
import {
  findProviderError,
  getProviderErrorAttributes,
} from "@/chat/pi/provider-error";
import { TurnFailedError } from "@/core/turn/failure";
import type { ToolsWake } from "@/core/tool";
import type { ClaimedTurn, TurnFailure } from "@/core/turn/state";
import { getWorkspace } from "@/chat/sandbox/workspaces/store";
import { codeModeAttemptId } from "@/chat/tool-runtime/codemode-result";
import { juniorThreadEvents } from "@/db/schema";
import {
  inputProvenance,
  instructionText,
  isAutomationRunInput,
  type SourcedTurnInput,
  type TurnRequester,
} from "@/turn-records/requester";
import { readTurnThread } from "@/turn-records/turn-behavior";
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
  turn: Pick<ClaimedTurn, "turnId" | "threadId">,
  { startSeq }: Pick<ToolsWake, "startSeq">,
): Promise<ToolActionRejectionCounts> {
  const rows = await executor
    .db()
    .select({ payload: juniorThreadEvents.payload })
    .from(juniorThreadEvents)
    .where(
      and(
        eq(juniorThreadEvents.threadId, turn.threadId),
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

export function requestedText({
  payload,
  source,
}: Pick<SourcedTurnInput, "payload" | "source">): string {
  if (isAutomationRunInput(source)) {
    return [
      payload.automationSkill
        ? `Run the ${payload.automationSkill} skill.`
        : "",
      instructionText(payload, source),
    ]
      .filter(Boolean)
      .join(" ");
  }
  return [
    payload.runtimeInput?.text ?? payload.text,
    payload.artifactComments
      ? artifactCommentsInput(payload.artifactComments).text
      : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

export async function createTurnToolReview(
  { executor, app }: TurnContextDeps,
  turn: Pick<ClaimedTurn, "turnId" | "threadId">,
  wake: ToolsWake,
  { inputs, requester, credentialContext, watch }: TurnRequester,
  activeWorkspaceId: () => string | undefined,
): Promise<ToolActionReview> {
  const [{ behavior }, rejectionCounts] = await Promise.all([
    readTurnThread({ executor }, turn, requester),
    readRejectionCounts({ executor }, turn, wake),
  ]);
  const { actor } = requester.payload;
  const requesterActor = inputProvenance(requester).actor;
  const userIntent =
    requesterIntentParts(
      inputs.map((input) => ({
        text: requestedText(input),
        provenance: inputProvenance(input),
      })),
      requesterActor,
    ).join("\n\n") || EMPTY_USER_INTENT;
  const automationInput = isAutomationRunInput(requester.source)
    ? requester.payload.text
    : undefined;

  return createToolActionReview({
    context: {
      app,
      actor,
      threadId: turn.threadId,
      threadIds: async () =>
        await readAncestorAndDescendantIds(executor.db(), turn.threadId),
      plugins: { registrations: app.plugins, catalog: app.catalog },
      credentialContext,
      lead: behavior.promptMode === "lead",
      source: requester.source,
      userIntent: () => userIntent,
      ...(automationInput ? { automationInput } : undefined),
      evidence: () => buildToolActionEvidence(wake.history),
      ...(requesterActor?.platform !== "system" || watch
        ? {
            rootThread: () =>
              readRootThread(app, {
                actor:
                  requesterActor?.platform !== "system"
                    ? requesterActor
                    : watch?.creator.brief
                      ? undefined
                      : watch?.creator.actor,
                threadId: turn.threadId,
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
        threadId: turn.threadId,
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
