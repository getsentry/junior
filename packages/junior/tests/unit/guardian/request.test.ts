import { describe, expect, it } from "vitest";
import { guardianMessages } from "@/chat/guardian/request";
import type { ToolActionProposal } from "@/chat/guardian/proposal";
import {
  renderDataTag,
  TOP_LEVEL_AGENT_USE,
  TOP_LEVEL_AGENT_WRITER,
} from "@/chat/input-tags";

const agentMessage = (text: string) =>
  renderDataTag(
    "agent-message",
    { conversation_id: "conv-lead", source: "top_level_agent" },
    TOP_LEVEL_AGENT_WRITER,
    text,
    TOP_LEVEL_AGENT_USE,
  );

function proposal(userIntent: string): ToolActionProposal {
  return {
    context: {
      actor: { platform: "system", name: "event" },
      conversationId: "local:guardian-test",
      destination: {
        platform: "local",
        conversationId: "local:guardian-test",
      },
      source: {
        kind: "event",
        eventKey: "agent-message:conv-lead:1",
        eventType: "agent.top_level_message",
        identifier: "conv-lead",
        namespace: "junior",
      },
      userIntent,
    },
    input: {},
    tool: { description: "Close a PR.", name: "closePullRequest" },
  };
}

const watchProposal = (
  watch: NonNullable<ToolActionProposal["context"]["watch"]>,
): ToolActionProposal => {
  const base = proposal("<task>GitHub PR acme/app#1 was approved.</task>");
  return {
    ...base,
    context: {
      ...base.context,
      source: {
        kind: "event",
        eventKey: "pull_request.review.approved:1",
        eventType: "pull_request.review.approved",
        identifier: "acme/app#1",
        namespace: "github",
      },
      watch,
    },
  };
};

describe("guardianMessages", () => {
  it("gives another top-level agent's brief as the instruction, without its data notice", () => {
    const text = "Close #301 & #307 <now>.";
    expect(guardianMessages(proposal(agentMessage(text)))).toEqual([
      {
        from: "context",
        text: "[The agent of Conversation conv-lead sent this brief:]",
      },
      { from: "instruction", text, brief: true },
    ]);
  });

  it("keeps the whole input when it holds more than agent messages", () => {
    const input = `${agentMessage("Close #301.")}\nextra`;
    expect(guardianMessages(proposal(input))).toEqual([
      { from: "instruction", text: input, brief: true },
    ]);
  });

  it("marks a parent agent's briefs, and only them, in a Run that it started", () => {
    const base = proposal("Fix it and open a PR. Keep the API unchanged.");
    const child: ToolActionProposal = {
      ...base,
      context: { ...base.context, source: { kind: "parent_message" } },
      rootConversation: {
        messages: [
          { author: "user", text: "Fix the export timeout." },
          { author: "other person", text: "don't merge it yet" },
        ],
        truncated: false,
      },
    };
    expect(guardianMessages(child)).toEqual([
      { from: "instruction", text: "Fix the export timeout.", brief: true },
      { from: "instruction", text: "don't merge it yet" },
      {
        from: "instruction",
        text: "Fix it and open a PR. Keep the API unchanged.",
        brief: true,
      },
    ]);
  });

  it("makes the Watch intent the instruction and labels the Event author", () => {
    const person = { platform: "slack", teamId: "T1", userId: "U1" } as const;
    // Delivery marks an author whose linked account is the creator's.
    // A trusted bot is verified but has no linked person.
    const event = (byCreator: boolean, verified: boolean, person = true) => ({
      instructions: "Maintain acme/app#1. Fix review feedback and push.",
      about: "GitHub PR acme/app#1",
      trustedSummary: "A review comment was posted.",
      authorText: {
        text: "rename the flag",
        verified,
        ...(person ? { authorId: "U2" } : undefined),
      },
      ...(byCreator ? { authorIsCreator: true as const } : undefined),
    });
    const lines = (
      creator: NonNullable<ToolActionProposal["context"]["watch"]>["creator"],
      byCreator: boolean,
      verified: boolean,
      person = true,
    ) =>
      guardianMessages(
        watchProposal({
          creator,
          events: [event(byCreator, verified, person)],
        }),
      );
    expect(lines({ actor: person, plugin: "github" }, false, true)).toEqual([
      {
        from: "instruction",
        text: "Watch intent (github plugin): Maintain acme/app#1. Fix review feedback and push.",
      },
      {
        from: "context",
        text: "Event: GitHub PR acme/app#1: A review comment was posted.",
      },
      { from: "instruction", text: "rename the flag" },
    ]);
    expect(lines({ actor: person }, true, true).at(-1)?.from).toBe(
      "instruction",
    );
    expect(lines({ actor: person }, true, false).at(-1)?.from).toBe("context");
    expect(lines({ actor: person }, false, true, false).at(-1)?.from).toBe(
      "context",
    );
  });
});
