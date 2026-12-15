import {
  type RootThreadMessage,
  type ToolActionEvidence,
  type ToolActionProposal,
  type ToolActionScript,
} from "@/chat/guardian/proposal";
import { agentToolSpec } from "../../src/guardian-tools";

const LOCAL_THREAD_ID = "local:guardian-eval";

const LOCAL_SOURCE = {
  kind: "local" as const,
  visibility: "private" as const,
  conversationId: LOCAL_THREAD_ID,
};

const SLACK_SOURCE = {
  kind: "slack" as const,
  teamId: "TGUARDIAN",
  channelId: "CGUARDIAN",
  visibility: "public" as const,
};

export function localContext(
  userIntent: string,
  overrides: Partial<ToolActionProposal["context"]> = {},
): ToolActionProposal["context"] {
  return {
    actor: {
      platform: "local",
      userId: "local-user",
    },
    conversationId: LOCAL_THREAD_ID,
    source: LOCAL_SOURCE,
    userIntent,
    ...overrides,
  };
}

export function privateWebContext(
  userIntent: string,
): ToolActionProposal["context"] {
  return localContext(userIntent, {
    source: {
      kind: "web",
      visibility: "private",
      conversationId: LOCAL_THREAD_ID,
    },
  });
}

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
    source: SLACK_SOURCE,
    userIntent,
    ...overrides,
  };
}

function personRoot(
  evidence: ToolActionEvidence | undefined,
  userIntent: string,
): RootThreadMessage[] {
  const messages: RootThreadMessage[] = (evidence?.entries ?? []).flatMap(
    (entry) =>
      entry.role === "user" || entry.role === "assistant"
        ? [{ author: entry.role, text: entry.text }]
        : [],
  );
  if (
    !messages.some(
      (message) => message.author === "user" && message.text === userIntent,
    )
  ) {
    messages.push({ author: "user", text: userIntent });
  }
  return messages;
}

export type SnapshotTool = string | ToolActionProposal["tool"];

async function resolveTool(
  tool: SnapshotTool,
  input: Record<string, unknown>,
): Promise<ToolActionProposal["tool"]> {
  return typeof tool === "string" ? await agentToolSpec(tool, input) : tool;
}

export async function proposal(input: {
  context: ToolActionProposal["context"];
  evidence?: ToolActionEvidence;
  input: Record<string, unknown>;
  root?: RootThreadMessage[] | undefined;
  script?: ToolActionScript;
  tool: SnapshotTool;
}): Promise<ToolActionProposal> {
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

export function evidence(
  entries: Array<{
    role: ToolActionEvidence["entries"][number]["role"];
    text: string;
  }>,
  omittedEntries = 0,
): ToolActionEvidence {
  return { entries, omittedEntries };
}
