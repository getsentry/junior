/**
 * Arms of the Guardian design suite over the `Guardian` interface.
 *
 * An arm sends the actions that the gate reviews to one Guardian, in one
 * request, as the gate does, and reports what the gate does with each
 * decision. A call that the gate does not review runs.
 */
import type { AppContext } from "@/app/context";
import { completeObject } from "@/chat/core-model";
import { createAgentGuardian } from "@/chat/guardian/agent/guardian";
import { mapBounded } from "@/core/fan-out";
import {
  ALWAYS_REVIEWED_TOOLS,
  type GuardianBatch,
} from "@/chat/guardian/gate";
import type { Guardian, Review } from "@/chat/guardian/guardian";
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
import { resolveGuardianModelId } from "./guardian-harness";
import { gateReviews, guardianEvalAgent } from "./guardian-tools";

// A model that the AI Gateway does not serve, so each review call fails as
// it does in a provider outage.
const UNAVAILABLE_MODEL_ID = "junior-evals/unavailable-model";

/** The review model of one request. */
function armModelId(reviewUnavailable: boolean | undefined): string {
  return reviewUnavailable ? UNAVAILABLE_MODEL_ID : resolveGuardianModelId();
}

/** The facts that production gives for the installed plugins. */
export async function installedPluginFacts() {
  const { app } = await guardianEvalAgent();
  return guardianPluginFacts(
    app.catalog.getProviders().map(({ manifest }) => manifest),
  );
}

/**
 * Make an arm that reviews each request with the Guardian of its model. It
 * reviews the calls that the gate reviews (`gate.ts`).
 */
export function guardianArm(
  guardian: (
    modelId: string,
    batch: GuardianBatch,
    destinationFacts: GuardianDestinationFact[],
    app: AppContext,
  ) => Guardian,
): GuardianArm {
  return async (request, { signal }) => {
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
          armModelId(request.reviewUnavailable),
          batch,
          request.destinationFacts ?? (await installedPluginFacts()),
          (await guardianEvalAgent()).app,
        ).review(await designGuardianRequest(proposals, request.facts), signal);
      } catch (error) {
        // A provider failure that the case did not ask for is a broken eval
        // run, not an outcome of the case.
        if (
          signal.aborted ||
          (error instanceof ProviderError && !request.reviewUnavailable)
        ) {
          throw error;
        }
        // The gate fails only the actions of the batch.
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

/** The agent Guardian, which production runs. */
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
