import { describe, expect, it, vi } from "vitest";
import {
  ChildAgentLimitError,
  AgentNameInUseError,
} from "@/chat/child-agents/errors";
import { createToolState } from "@/chat/tool-support/create-tools";
import { createStartAgentTool } from "@/chat/tools/runtime/start-agent";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import { useAppContext } from "../../fixtures/app-context";

const testApp = useAppContext();
const PARENT = "conversation:parent";

describe("startAgent", () => {
  it("normalizes nullable optional fields before invoking the runtime control", async () => {
    const spawnAgent = vi.fn().mockResolvedValue({
      childThreadId: "agent:one",
    });
    const tool = createStartAgentTool(
      testApp(),
      PARENT,
      spawnAgent,
      {
        cost: { owner: "none" },
        modelId: testApp().config.bot.fastModelId,
      },
      createToolState(),
    );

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
      thread_id: "agent:one",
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
      childThreadId: "agent:one",
    });
    const tool = createStartAgentTool(
      testApp(),
      PARENT,
      spawnAgent,
      {
        cost: { owner: "none" },
        modelId: testApp().config.bot.fastModelId,
      },
      createToolState(),
    );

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
    const tool = createStartAgentTool(
      testApp(),
      PARENT,
      vi.fn(),
      {
        cost: { owner: "none" },
        modelId: testApp().config.bot.fastModelId,
      },
      createToolState(),
    );

    await expect(
      tool.execute!(
        tool.prepareArguments({ task: "Investigate the failing checks." }),
        {},
      ),
    ).rejects.toBeInstanceOf(ToolInputError);
  });

  it("points a used name to messageAgent", async () => {
    const tool = createStartAgentTool(
      testApp(),
      PARENT,
      vi.fn().mockRejectedValue(new AgentNameInUseError("researcher")),
      {
        cost: { owner: "none" },
        modelId: testApp().config.bot.fastModelId,
      },
      createToolState(),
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
      testApp(),
      PARENT,
      vi.fn().mockRejectedValue(new ChildAgentLimitError(8)),
      {
        cost: { owner: "none" },
        modelId: testApp().config.bot.fastModelId,
      },
      createToolState(),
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
