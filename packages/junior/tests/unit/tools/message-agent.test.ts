import { describe, expect, it, vi } from "vitest";
import { AgentStoppedError } from "@/chat/child-agents/errors";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import {
  createMessageAgentTool,
  messageAgentToolDefinition,
} from "@/chat/tools/runtime/message-agent";
import { TOP_LEVEL_AGENT_MESSAGE_EVENT_TYPE } from "@/chat/child-agents/result-event-type";

const sentBy = (sender: string) => ({
  kind: "event" as const,
  eventKey: `agent-message:${sender}:1`,
  eventType: TOP_LEVEL_AGENT_MESSAGE_EVENT_TYPE,
  identifier: sender,
  namespace: "junior",
});

describe("messageAgent", () => {
  it("tells a stopped conversation to end its turn", async () => {
    const tool = createMessageAgentTool(
      vi.fn().mockRejectedValue(new AgentStoppedError()),
    );

    await expect(
      tool.execute!(
        { text: "Check it again.", to: "agent:child" },
        { toolCallId: "call-1" },
      ),
    ).rejects.toSatisfy(
      (error) =>
        error instanceof ToolInputError &&
        error.message ===
          "This conversation is stopped, so it cannot give work to child agents. Do not start more work. End this turn.",
    );
  });

  it("tells the current Guardian when a message replies to the agent that sent the request", () => {
    const describe = messageAgentToolDefinition.describeProposal!;
    const text = "Rebased. Checks are running.";

    expect(describe({ to: "agent:lead", text }, sentBy("agent:lead"))).toBe(
      "Reply to the agent that sent this request.",
    );
    expect(describe({ to: "parent", text }, { kind: "parent_message" })).toBe(
      "Reply to the agent that sent this request.",
    );
    expect(
      describe({ to: "agent:other", text }, sentBy("agent:lead")),
    ).toBeUndefined();
    expect(
      describe({ to: "agent:child", text }, { kind: "parent_message" }),
    ).toBeUndefined();
  });
});
