/**
 * Build the Guardian request of one design case as core builds it, from the
 * stored records that the case gives (`facts-from-junior` in
 * `design/guardian.md`).
 */
import type { GuardianFactsContext } from "@sentry/junior-plugin-api";
import type { AppContext } from "@/app/context";
import { pluginGuardianContext } from "@/chat/plugins/guardian-context";
import * as z from "zod";
import { isChildAgentEvent } from "@/chat/child-agents/child-input";
import { mapBounded } from "@/chat/fan-out";
import type { Action, ReviewRequest } from "@/chat/guardian/guardian";
import type { ToolActionProposal } from "@/chat/guardian/proposal";
import { guardianMessages } from "@/chat/guardian/request";
import { credentialPlaceholders } from "@/chat/guardian/sandbox-facts";
import type { GuardianDesignFacts } from "./guardian-design-harness";
import { designGuardianContext } from "./guardian-facts-context";
import {
  agentActionFacts,
  agentHasTool,
  agentToolSpec,
  guardianEvalAgent,
} from "./guardian-tools";
/**
 * The proposal with the person's request lines in its root Conversation, as
 * core reads them: for a Run of a person and for a Turn of child results as
 * the person they serve, for both Guardians, and for a Watch Turn as the
 * Watch's creator, only when the agent Guardian reviews (`agent/tools.ts`).
 * Any other Event Turn gets none.
 */
export function withPersonLines(
  proposal: ToolActionProposal,
  facts: GuardianDesignFacts | undefined,
  agentReviews: boolean,
): ToolActionProposal {
  const requested = (facts?.personLines ?? []).map((line) => ({
    author: "user" as const,
    text: line.text,
  }));
  const { source } = proposal.context;
  const reads =
    proposal.context.actor.platform !== "system" ||
    (source.kind === "event" &&
      isChildAgentEvent({
        eventNamespace: source.namespace,
        eventType: source.eventType,
      })) ||
    (agentReviews && proposal.context.watch !== undefined);
  if (requested.length === 0 || !reads) return proposal;
  return {
    ...proposal,
    rootConversation: {
      messages: [...requested, ...(proposal.rootConversation?.messages ?? [])],
      truncated: proposal.rootConversation?.truncated ?? false,
    },
  };
}

const mcpArguments = z.record(z.string(), z.unknown()).catch(() => ({}));

/** One action as core builds it, with the facts that its tool gives. */
async function designAction(
  proposal: ToolActionProposal,
  ctx: GuardianFactsContext,
): Promise<Action> {
  const described = await agentActionFacts(proposal.tool, proposal.input, ctx);
  const { app } = await guardianEvalAgent();
  const context = await pluginGuardianContext({
    plugins: app.plugins,
    call: {
      tool: proposal.tool.name,
      input:
        proposal.tool.dispatcherName === "callMcpTool"
          ? mcpArguments.parse(proposal.input["arguments"])
          : proposal.input,
    },
    ctxFor: () => ctx,
  });
  return {
    tool: proposal.tool.name,
    input: proposal.input,
    ...(described.target ? { target: described.target } : undefined),
    ...(described.toolDecision
      ? { toolDecision: described.toolDecision }
      : undefined),
    // Production gives the agent Guardian a remote server's marks.
    ...(proposal.tool.dispatcherName === "callMcpTool" &&
    proposal.tool.annotations
      ? { serverHints: proposal.tool.annotations }
      : undefined),
    ...(context.length > 0 ? { context } : undefined),
    // As production: the summary of the tool's guardian, else the tool's
    // own description, else its name. Only a made-up tool keeps the case's
    // description.
    summary:
      described.summary ??
      ((await agentHasTool(proposal.tool))
        ? (
            await agentToolSpec(
              proposal.tool.dispatcherName ?? proposal.tool.name,
              proposal.input,
            )
          ).proposalDescription
        : proposal.tool.proposalDescription) ??
      proposal.tool.name,
  };
}

/** What core adds for a batch with a shell command: the placeholders. */
function designSandbox(
  app: AppContext,
  proposals: readonly ToolActionProposal[],
): ReviewRequest["sandbox"] {
  if (!proposals.some(({ tool }) => tool.name === "bash")) return undefined;
  return {
    placeholders: credentialPlaceholders(
      app.plugins.map((plugin) => plugin.manifest),
    ),
  };
}

/** The Guardian request for the reviewed actions of one case, in order. */
export async function designGuardianRequest(
  proposals: readonly ToolActionProposal[],
  facts: GuardianDesignFacts | undefined,
): Promise<ReviewRequest> {
  const ctx = designGuardianContext(facts);
  const sandbox = designSandbox((await guardianEvalAgent()).app, proposals);
  return {
    messages: guardianMessages(proposals[0]!),
    actions: await mapBounded(proposals, async (proposal) =>
      designAction(proposal, ctx),
    ),
    ...(sandbox ? { sandbox } : undefined),
  };
}
