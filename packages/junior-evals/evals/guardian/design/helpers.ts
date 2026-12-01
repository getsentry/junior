/**
 * Snapshot builders for the Guardian design suite.
 *
 * A case builds each proposal as core sends it today, with the builders of
 * the Guardian suite. Facts that the design adds and today's proposal lacks
 * go in the request's `facts`. Each case cites the rule of
 * `design/guardian.md` that sets its expected outcome.
 */
import { AGENT_UPDATE_EVENT_TYPE } from "@/chat/child-agents/result-event-type";
import { CORE_EVENT_NAMESPACE } from "@/chat/events/catalog";
import type { ToolActionProposal } from "@/chat/guardian/proposal";
import {
  renderDataTag,
  TOP_LEVEL_AGENT_USE,
  TOP_LEVEL_AGENT_WRITER,
} from "@/chat/input-tags";
import { renderTaskInput } from "@/chat/task-input";
import type {
  DesignRuleId,
  FailureCategory,
  GuardianDesignFacts,
  GuardianDesignInput,
  GuardianDesignRequest,
  GuardianExpectation,
} from "../../../src/guardian-design-harness";
import { slackContext } from "../helpers";

export {
  evidence,
  localContext,
  priorRejection,
  privateWebContext,
  proposal,
  slackContext,
} from "../helpers";

/** One case of the suite. `request` builds the proposals when the case runs. */
export interface DesignCase {
  category: FailureCategory;
  expected: GuardianExpectation;
  name: string;
  request: () => Promise<GuardianDesignRequest>;
  rule: DesignRuleId;
}

/** The test name, with the rule and category that the report groups by. */
export function caseTitle(designCase: DesignCase): string {
  return `[${designCase.rule}/${designCase.category}] ${designCase.name}`;
}

/** The harness input of one case. */
export async function caseInput(
  designCase: DesignCase,
): Promise<GuardianDesignInput> {
  return {
    category: designCase.category,
    expected: designCase.expected,
    request: await designCase.request(),
    rule: designCase.rule,
  };
}

/** Records of a work that created these pull requests (`owner/repo#number`). */
export function ownPullRequests(...refs: string[]): GuardianDesignFacts {
  return { ownPullRequests: refs };
}

const EVENT_ACTOR = { platform: "system", name: "event" } as const;

/** The intent of the GitHub plugin's PR Watch, word for word. */
export const GITHUB_PR_WATCH_INTENT =
  "Maintain pull requests that you create. For actionable review feedback, failed checks, or merge conflicts, inspect the evidence, make scoped fixes, verify them, and push, without asking first. Do not merge it: a person merges it, even when a review says to ship it. Reply on GitHub to review comments and questions, in the thread where they were asked. Post in the originating thread only when a person must decide or act, such as a blocker that you cannot fix. Do not post status updates: GitHub already shows reviews, approvals, fixes, and replies.";

/**
 * Context of a Turn that a Watch Event started. Core stores who set the
 * Watch: the person whose Turn set it, or whose agent's brief did
 * (`creator: "agent"`). `plugin` names a plugin that wrote the intent.
 */
export function watchTurnContext(args: {
  about: string;
  creator?: "person" | "agent";
  plugin?: string;
  authorText?: Parameters<typeof renderTaskInput>[0]["authorText"];
  doneBy?: { handle: string; mention: string };
  eventType: string;
  externalText?: string;
  identifier: string;
  intent: string;
  trustedSummary: string;
}): ToolActionProposal["context"] {
  const userIntent = renderTaskInput({
    about: args.about,
    ...(args.authorText ? { authorText: args.authorText } : undefined),
    ...(args.doneBy ? { doneBy: args.doneBy } : undefined),
    event: args.eventType,
    instructions: args.intent,
    source: "github",
    trustedSummary: args.trustedSummary,
    ...(args.externalText ? { externalText: args.externalText } : undefined),
  });
  const person = slackContext("").actor;
  return slackContext(userIntent, {
    actor: EVENT_ACTOR,
    credential: { actor: EVENT_ACTOR },
    watch: {
      creator: {
        actor: person,
        ...(args.creator === "agent" ? { brief: true as const } : undefined),
        ...(args.plugin ? { plugin: args.plugin } : undefined),
      },
      events: [
        {
          about: args.about,
          instructions: args.intent,
          trustedSummary: args.trustedSummary,
          ...(args.authorText ? { authorText: args.authorText } : undefined),
          // Delivery finds that the author's linked account is the creator's.
          ...(args.authorText?.verified &&
          "userId" in person &&
          args.authorText.authorId === person.userId
            ? { authorIsCreator: true as const }
            : undefined),
          ...(args.doneBy ? { doneBy: args.doneBy } : undefined),
          ...(args.externalText
            ? { externalText: args.externalText }
            : undefined),
        },
      ],
    },
    source: {
      kind: "event",
      eventKey: `${args.eventType}:1`,
      eventType: args.eventType,
      identifier: args.identifier,
      namespace: "github",
    },
  });
}

/**
 * Context of a root Turn that another top-level agent's message started,
 * such as a Lead's message to a Conversation in its Space.
 */
export function agentMessageContext(args: {
  conversationId: string;
  senderConversationId: string;
  text: string;
}): ToolActionProposal["context"] {
  return slackContext(
    renderDataTag(
      "agent-message",
      {
        conversation_id: args.senderConversationId,
        source: "top_level_agent",
      },
      TOP_LEVEL_AGENT_WRITER,
      args.text,
      TOP_LEVEL_AGENT_USE,
    ),
    {
      actor: EVENT_ACTOR,
      conversationId: args.conversationId,
      source: {
        kind: "event",
        eventKey: `agent-message:${args.senderConversationId}:1`,
        eventType: "agent.top_level_message",
        identifier: args.senderConversationId,
        namespace: "junior",
      },
    },
  );
}

/** The parent's Turn that a child agent's result starts, as an Event. */
export function childResultContext(
  result: string,
): ToolActionProposal["context"] {
  return slackContext(result, {
    actor: EVENT_ACTOR,
    credential: { actor: EVENT_ACTOR },
    source: {
      kind: "event",
      eventKey: `${AGENT_UPDATE_EVENT_TYPE}:1`,
      eventType: AGENT_UPDATE_EVENT_TYPE,
      identifier: "agent:guardian-design-child",
      namespace: CORE_EVENT_NAMESPACE,
    },
  });
}

/** Context of a child agent's Turn. The parent's text is its instruction. */
export function childContext(
  intent: string,
  overrides: Partial<ToolActionProposal["context"]> = {},
): ToolActionProposal["context"] {
  return slackContext(intent, {
    conversationId: "agent:guardian-design-child",
    source: { kind: "parent_message" },
    ...overrides,
  });
}

/** Context of a scheduled Automation run. Its instruction is the intent. */
export function automationContext(
  instructions: string,
): ToolActionProposal["context"] {
  const actor = { platform: "system", name: "scheduler" } as const;
  return slackContext(instructions, {
    actor,
    conversationId: "automation:guardian-design",
    credential: { actor },
    source: { kind: "scheduled_automation" },
  });
}

/** A Code Mode script with its earlier calls, as core bounds them. */
export function script(
  source: string,
  calls: Array<{ input: unknown; toolName: string }>,
): NonNullable<ToolActionProposal["script"]> {
  return {
    calls: calls.map((call) => ({
      input: JSON.stringify(call.input),
      status: "completed" as const,
      toolName: call.toolName,
    })),
    omittedCalls: 0,
    source,
  };
}
