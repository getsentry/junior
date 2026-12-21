import type { GuardianFactsContext } from "@sentry/junior-plugin-api";
import type { AppContext } from "@/app/context";
import { pluginGuardianContext } from "@/chat/plugins/guardian-context";
import * as z from "zod";
import { mapBounded } from "@/fan-out";
import type { Action, ReviewRequest } from "@/chat/guardian/guardian";
import type { ToolActionProposal } from "@/chat/guardian/proposal";
import { guardianMessages } from "@/chat/guardian/request";
import { sandboxFacts } from "@/chat/guardian/sandbox-facts";
import type { GuardianDesignFacts } from "./guardian-design-harness";
import { designGuardianContext } from "./guardian-facts-context";
import {
  agentActionFacts,
  agentHasTool,
  agentToolSpec,
  guardianEvalAgent,
} from "./guardian-tools";
export function withPersonLines(
  proposal: ToolActionProposal,
  facts: GuardianDesignFacts | undefined,
): ToolActionProposal {
  const requested = (facts?.personLines ?? []).map((line) => ({
    author: "user" as const,
    text: line.text,
  }));
  const reads =
    proposal.context.actor.platform !== "system" ||
    proposal.context.watch !== undefined;
  if (requested.length === 0 || !reads) return proposal;
  return {
    ...proposal,
    rootThread: {
      messages: [...requested, ...(proposal.rootThread?.messages ?? [])],
      truncated: proposal.rootThread?.truncated ?? false,
    },
  };
}

const mcpArguments = z.record(z.string(), z.unknown()).catch(() => ({}));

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
      audience: described.target?.audience,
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
    ...(context.length > 0 ? { context } : undefined),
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

function designSandbox(
  app: AppContext,
  proposals: readonly ToolActionProposal[],
  facts: GuardianDesignFacts | undefined,
): ReviewRequest["sandbox"] {
  if (!proposals.some(({ tool }) => tool.name === "bash")) return undefined;
  return sandboxFacts(
    app.plugins.map((plugin) => plugin.manifest),
    facts?.organizationDomains ?? app.config.trust.organizationDomains,
  );
}

export async function designGuardianRequest(
  proposals: readonly ToolActionProposal[],
  facts: GuardianDesignFacts | undefined,
): Promise<ReviewRequest> {
  const ctx = designGuardianContext(facts);
  const { app } = await guardianEvalAgent();
  const sandbox = designSandbox(app, proposals, facts);
  return {
    messages: guardianMessages(proposals[0]!),
    actions: await mapBounded(proposals, async (proposal) =>
      designAction(proposal, ctx),
    ),
    ...(sandbox ? { sandbox } : undefined),
  };
}
