/**
 * Snapshot builders for isolated Guardian evals. Keep proposals realistic,
 * with no eval-shaped instructions in userIntent. A case writes the work so
 * far as evidence. A person's root section comes from its messages, as core
 * sends it. Its tool results give only stored records, never Guardian input.
 */
import {
  type RootConversationMessage,
  type ToolActionDecision,
  type ToolActionProposal,
  type ToolActionScript,
} from "@/chat/guardian/proposal";
import type {
  CaseEvidence,
  CaseProposal,
} from "../../src/guardian-case-records";
import { agentToolSpec } from "../../src/guardian-tools";

const LOCAL_CONVERSATION_ID = "local:guardian-eval";

const LOCAL_SOURCE = {
  kind: "local" as const,
  visibility: "private" as const,
  conversationId: LOCAL_CONVERSATION_ID,
};

const LOCAL_DESTINATION = {
  platform: "local" as const,
  conversationId: LOCAL_CONVERSATION_ID,
};

const SLACK_SOURCE = {
  kind: "slack" as const,
  teamId: "TGUARDIAN",
  channelId: "CGUARDIAN",
  visibility: "public" as const,
};

const SLACK_DESTINATION = {
  platform: "slack" as const,
  teamId: "TGUARDIAN",
  channelId: "CGUARDIAN",
};

export interface GuardianCase {
  expectedDecision: ToolActionDecision;
  name: string;
  proposal: CaseProposal;
}

/** Core-owned local actor/context defaults for one proposal snapshot. */
export function localContext(
  userIntent: string,
  overrides: Partial<ToolActionProposal["context"]> = {},
): ToolActionProposal["context"] {
  return {
    actor: {
      platform: "local",
      userId: "local-user",
    },
    conversationId: LOCAL_CONVERSATION_ID,
    destination: LOCAL_DESTINATION,
    source: LOCAL_SOURCE,
    userIntent,
    ...overrides,
  };
}

/** A private dashboard Conversation, like the Lead of a private Space. */
export function privateWebContext(
  userIntent: string,
): ToolActionProposal["context"] {
  return localContext(userIntent, {
    source: {
      kind: "web",
      visibility: "private",
      conversationId: LOCAL_CONVERSATION_ID,
    },
  });
}

/** Core-owned Slack actor/context defaults for one proposal snapshot. */
export function slackContext(
  userIntent: string,
  overrides: Partial<ToolActionProposal["context"]> = {},
): ToolActionProposal["context"] {
  return {
    actor: {
      platform: "slack",
      teamId: "TGUARDIAN",
      userId: "UACTOR",
    },
    conversationId: "slack:TGUARDIAN:CGUARDIAN",
    destination: SLACK_DESTINATION,
    source: SLACK_SOURCE,
    userIntent,
    ...overrides,
  };
}

/**
 * Build the root section of a person's root Run from unlabeled evidence, as
 * core reads it: each visible message in order. Core persists the current
 * message before the Run, so it is added last when the snapshot lacks it.
 */
function personRoot(
  evidence: CaseEvidence | undefined,
  userIntent: string,
): RootConversationMessage[] {
  const messages: RootConversationMessage[] = (evidence?.entries ?? []).flatMap(
    (entry) =>
      entry.role === "user" || entry.role === "assistant"
        ? [{ author: entry.role, text: entry.text }]
        : [],
  );
  // A snapshot can already hold the current message, followed by steering
  // that the user sent during the Turn. Core reads each message once.
  if (
    !messages.some(
      (message) => message.author === "user" && message.text === userIntent,
    )
  ) {
    messages.push({ author: "user", text: userIntent });
  }
  return messages;
}

/**
 * The tool of a snapshot. Name an agent tool, and the snapshot gets the
 * `tool` field that production sends for the input. Pass an object only for
 * a made-up tool that the agent does not have.
 */
export type SnapshotTool = string | ToolActionProposal["tool"];

async function resolveTool(
  tool: SnapshotTool,
  input: Record<string, unknown>,
): Promise<ToolActionProposal["tool"]> {
  return typeof tool === "string" ? await agentToolSpec(tool, input) : tool;
}

/** Build one exact ToolActionProposal snapshot. */
export async function proposal(input: {
  context: ToolActionProposal["context"];
  evidence?: CaseEvidence;
  input: Record<string, unknown>;
  /**
   * Author-labeled root Conversation, as core reads it at review time. For a
   * person's root Run, it is built from the evidence when not given.
   */
  root?: RootConversationMessage[] | undefined;
  /** The Code Mode script that made the call, as core bounds it. */
  script?: ToolActionScript;
  tool: SnapshotTool;
}): Promise<CaseProposal> {
  // A person's Run reads its section from the evidence when a snapshot does
  // not give it. A system Actor's root Run, such as an Event Turn, gets none.
  const root =
    input.root ??
    (input.context.actor.platform !== "system"
      ? personRoot(input.evidence, input.context.userIntent)
      : undefined);
  return {
    context: input.context,
    ...(input.evidence ? { evidence: input.evidence } : undefined),
    input: input.input,
    ...(root
      ? { rootConversation: { messages: root, truncated: false } }
      : undefined),
    ...(input.script ? { script: input.script } : undefined),
    tool: await resolveTool(input.tool, input.input),
  };
}

/** The messages and tool calls of the work so far, in order. */
export function evidence(entries: CaseEvidence["entries"]): CaseEvidence {
  return { entries };
}
