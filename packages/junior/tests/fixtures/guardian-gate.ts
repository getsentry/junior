/** Shared setup of the Guardian gate unit tests. */
import { vi } from "vitest";
import type { AppContext } from "@/app/context";
import { readAncestorAndDescendantIds } from "@/conversations/sql/conversation-tree";
import type { AnyToolDefinition } from "@/chat/tool-support/definition";
import { mapBounded } from "@/core/fan-out";
import {
  createToolActionReview,
  reviewToolActions,
  type GuardianBatch,
  type ToolActionReview,
  type ToolActionReviewContext,
} from "@/chat/guardian/gate";
import type { Guardian, Review, Rule } from "@/chat/guardian/guardian";
import type { ToolActionProposal } from "@/chat/guardian/proposal";

/** A scripted decision for one proposal. `none` names no rule. */
export interface ProposalReview extends Omit<Review, "rule"> {
  rule?: Rule | "none";
}

/** A fake Guardian model that decides one proposal at a time. */
export interface ProposalReviewer {
  review(
    proposal: ToolActionProposal,
    options?: { signal?: AbortSignal },
  ): Promise<ProposalReview>;
}

/**
 * A Guardian that sends each action's proposal to `reviewer`, so a test
 * scripts decisions from the proposal that the gate built.
 */
export function proposalGuardian(
  reviewer: ProposalReviewer,
  batch: GuardianBatch,
): Guardian {
  return {
    async review(request, signal) {
      if (request.actions.length !== batch.proposals.length) {
        throw new Error("Each action needs the proposal that the gate built.");
      }
      return await mapBounded(
        batch.proposals,
        async (proposal): Promise<Review> => {
          const { rule, ...review } = await reviewer.review(proposal, {
            signal,
          });
          return rule && rule !== "none" ? { ...review, rule } : review;
        },
        4,
      );
    },
  };
}

export const LOCAL_SOURCE = {
  kind: "local",
  visibility: "private",
  conversationId: "local:approval-test",
} as const;
export const LOCAL_DESTINATION = {
  platform: "local",
  conversationId: "local:approval-test",
} as const;

/** A gate review of a scheduled run, with the given reviewer. */
export function reviewContext(
  app: Pick<AppContext, "catalog" | "config" | "plugins" | "sql" | "state">,
  reviewer: ProposalReviewer,
  overrides: Partial<ToolActionReviewContext> = {},
): ToolActionReview {
  return createToolActionReview({
    context: {
      actor: {
        platform: "system",
        name: "scheduler",
      },
      conversationId: "local:approval-test",
      ...guardianAppDeps(app, "local:approval-test"),
      credentialContext: {
        actor: {
          platform: "system",
          name: "scheduler",
        },
        subject: {
          type: "user",
          userId: "U123",
          allowedWhen: "scheduled-automation",
          taskId: "task-123",
          binding: {
            type: "scheduled-automation",
            plugin: "scheduler",
            taskId: "task-123",
            signature: "must-not-reach-guardian",
          },
        },
      },
      destination: LOCAL_DESTINATION,
      source: LOCAL_SOURCE,
      userIntent: () => "Run my scheduled report.",
      evidence: () => ({
        entries: [
          { role: "user", text: "Run the report I described yesterday." },
        ],
        omittedEntries: 2,
      }),
      ...overrides,
    },
    onFatal: () => undefined,
    onDecision: vi.fn(async () => undefined),
    guardian: (batch) => proposalGuardian(reviewer, batch),
  });
}

/** Review a batch of one action, as the tool adapter does. */
export async function reviewToolAction(
  toolCallId: string,
  toolName: string,
  tool: AnyToolDefinition,
  input: Record<string, unknown>,
  review: ToolActionReview | undefined,
): Promise<Review | undefined> {
  const results = await reviewToolActions(
    [{ toolCallId, toolName, tool, input }],
    review,
  );
  const result = results.get(toolCallId)!;
  if (!result.allowed) {
    throw result.error;
  }
  return result.decision;
}

/** A plain tool definition with the given fields. */
export function definition(
  overrides: Partial<AnyToolDefinition> = {},
): AnyToolDefinition {
  return {
    description: "Generate the scheduled report.",
    inputSchema: {},
    execute: async () => ({ ok: true }),
    ...overrides,
  };
}

/** The plugins and Conversation tree that the gate reads, as in the app. */
export function guardianAppDeps(
  app: Pick<AppContext, "catalog" | "config" | "plugins" | "sql" | "state">,
  conversationId: string,
): Pick<ToolActionReviewContext, "app" | "conversationIds" | "plugins"> {
  return {
    app,
    conversationIds: async () =>
      await readAncestorAndDescendantIds(app.sql.db(), conversationId),
    plugins: { registrations: app.plugins, catalog: app.catalog },
  };
}
