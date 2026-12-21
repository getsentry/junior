import type { AppContext } from "@/app/context";
import { completeObject } from "@/chat/core-model";
import { createAgentGuardian } from "@/chat/guardian/agent/guardian";
import { mapBounded } from "@/fan-out";
import {
  ALWAYS_REVIEWED_TOOLS,
  type GuardianBatch,
} from "@/chat/guardian/gate";
import type {
  Guardian,
  Review,
  ReviewRequest,
} from "@/chat/guardian/guardian";
import {
  guardianPluginFacts,
  type GuardianDestinationFact,
} from "@/chat/guardian/policy";
import { ProviderError } from "@/chat/services/provider-error";
import type {
  GuardianArm,
  GuardianDesignResult,
} from "./guardian-design-harness";
import {
  designGuardianRequest,
  withPersonLines,
} from "./guardian-design-request";
import {
  gateReviews,
  guardianEvalAgent,
  guardianModelId,
} from "./guardian-tools";

const UNAVAILABLE_MODEL_ID = "junior-evals/unavailable-model";

async function armModelId(
  reviewUnavailable: boolean | undefined,
): Promise<string> {
  return reviewUnavailable ? UNAVAILABLE_MODEL_ID : await guardianModelId();
}

async function installedPluginFacts() {
  const { app } = await guardianEvalAgent();
  return guardianPluginFacts(
    app.catalog.getProviders().map(({ manifest }) => manifest),
  );
}

function requestForAttempt(
  request: ReviewRequest,
  attempt: number,
): ReviewRequest {
  const last = request.messages.at(-1);
  if (!last) return request;
  return {
    ...request,
    messages: [
      ...request.messages.slice(0, -1),
      { ...last, text: `${last.text}${" ".repeat(attempt)}` },
    ],
  };
}

export function guardianArm(
  guardian: (
    modelId: string,
    batch: GuardianBatch,
    destinationFacts: GuardianDestinationFact[],
    app: AppContext,
  ) => Guardian,
): GuardianArm {
  return async (request, { signal, attempt = 0 }) => {
    const reviewed = await mapBounded(
      request.actions,
      async (proposal) =>
        ALWAYS_REVIEWED_TOOLS.has(proposal.tool.name) ||
        (await gateReviews(proposal)),
    );
    const indexes = request.actions.flatMap((_, index) =>
      reviewed[index] ? [index] : [],
    );
    let reviews: Review[] | undefined = [];
    if (indexes.length > 0) {
      const proposals = indexes.map((index) =>
        withPersonLines(request.actions[index]!, request.facts),
      );
      const batch: GuardianBatch = { proposals };
      try {
        reviews = await guardian(
          await armModelId(request.reviewUnavailable),
          batch,
          request.destinationFacts ?? (await installedPluginFacts()),
          (await guardianEvalAgent()).app,
        ).review(
          requestForAttempt(
            await designGuardianRequest(proposals, request.facts),
            attempt,
          ),
          signal,
        );
      } catch (error) {
        if (
          signal.aborted ||
          (error instanceof ProviderError && !request.reviewUnavailable)
        ) {
          throw error;
        }
        reviews = undefined;
      }
    }
    let next = 0;
    const actions: GuardianDesignResult["actions"] = reviewed.map(
      (needsReview) => {
        if (!needsReview) {
          return { outcome: "allow" };
        }
        if (!reviews) {
          return { outcome: "unavailable" };
        }
        const review = reviews[next++];
        if (!review) {
          throw new Error("A reviewed action has no Guardian review.");
        }
        return {
          outcome: review.decision,
          reason: review.reason,
          ...(review.rule ? { rule: review.rule } : undefined),
          ...(review.costUsd !== undefined
            ? { costUsd: review.costUsd }
            : undefined),
        };
      },
    );
    return { actions };
  };
}

export const agentGuardianArm = guardianArm(
  (modelId, batch, destinationFacts, app) =>
    createAgentGuardian(
      app,
      {
        completeObject,
        destinationFacts,
        modelId,
      },
      batch,
    ),
);
