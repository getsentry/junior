import { getAppContext } from "@/app/context";
import { describe, expect, it, vi } from "vitest";
import {
  ChildAgentLimitError,
  AgentNameInUseError,
} from "@/chat/child-agents/errors";
import { createStartAgentTool } from "@/chat/tools/runtime/start-agent";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import { useAppContext } from "../../fixtures/app-context";

useAppContext();

describe("startAgent", () => {
  it("normalizes nullable optional fields before invoking the runtime control", async () => {
    const spawnAgent = vi.fn().mockResolvedValue({
      childConversationId: "agent:one",
    });
    const tool = createStartAgentTool(getAppContext(), spawnAgent, {
      cost: { owner: "none" },
      modelId: getAppContext().config.bot.fastModelId,
    });

    await expect(
      tool.execute!(
        tool.prepareArguments({
          task: "Investigate the failing checks.",
          title: " Failing checks ",
          name: null,
          reasoning_level: null,
        }),
        { toolCallId: "call-1" },
      ),
    ).resolves.toEqual({
      conversation_id: "agent:one",
    });
    expect(spawnAgent).toHaveBeenCalledWith(
      {
        task: "Investigate the failing checks.",
        title: "Failing checks",
      },
      { toolCallId: "call-1" },
    );
  });

  it("passes the agent type and fork through", async () => {
    const spawnAgent = vi.fn().mockResolvedValue({
      childConversationId: "agent:one",
    });
    const tool = createStartAgentTool(getAppContext(), spawnAgent, {
      cost: { owner: "none" },
      modelId: getAppContext().config.bot.fastModelId,
    });

    await tool.execute!(
      tool.prepareArguments({
        agent_type: "explore",
        fork: true,
        task: "Check the other path.",
        title: "Other path",
      }),
      { toolCallId: "call-fork" },
    );
    expect(spawnAgent).toHaveBeenCalledWith(
      {
        agentType: "explore",
        fork: true,
        task: "Check the other path.",
        title: "Other path",
      },
      { toolCallId: "call-fork" },
    );
  });

  it("requires the runtime tool call id used for durable replay", async () => {
    const tool = createStartAgentTool(getAppContext(), vi.fn(), {
      cost: { owner: "none" },
      modelId: getAppContext().config.bot.fastModelId,
    });

    await expect(
      tool.execute!(
        tool.prepareArguments({ task: "Investigate the failing checks." }),
        {},
      ),
    ).rejects.toBeInstanceOf(ToolInputError);
  });

  it("points a used name to messageAgent", async () => {
    const tool = createStartAgentTool(
      getAppContext(),
      vi.fn().mockRejectedValue(new AgentNameInUseError("researcher")),
      {
        cost: { owner: "none" },
        modelId: getAppContext().config.bot.fastModelId,
      },
    );

    await expect(
      tool.execute!(
        tool.prepareArguments({
          task: "Investigate the failing checks.",
          title: "Failing checks",
          name: "researcher",
        }),
        { toolCallId: "call-busy" },
      ),
    ).rejects.toSatisfy(
      (error) =>
        error instanceof ToolInputError &&
        error.message.includes(
          'A child agent named "researcher" already exists',
        ) &&
        error.message.includes("Use messageAgent"),
    );
  });

  it("maps parent fan-out limit errors to tool input errors", async () => {
    const tool = createStartAgentTool(
      getAppContext(),
      vi.fn().mockRejectedValue(new ChildAgentLimitError(8)),
      {
        cost: { owner: "none" },
        modelId: getAppContext().config.bot.fastModelId,
      },
    );

    await expect(
      tool.execute!(
        tool.prepareArguments({
          task: "Investigate the failing checks.",
          title: "Failing checks",
        }),
        { toolCallId: "call-limit" },
      ),
    ).rejects.toSatisfy(
      (error) =>
        error instanceof ToolInputError &&
        error.message.includes("active child agents") &&
        error.message.includes("Wait for active children"),
    );
  });
});
