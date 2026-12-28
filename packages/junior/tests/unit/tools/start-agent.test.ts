import { describe, expect, it, vi } from "vitest";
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
    const tool = createStartAgentTool(testApp(), PARENT, spawnAgent, {
      cost: { owner: "none" },
      modelId: testApp().config.bot.fastModelId,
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

  it("requires the runtime tool call id used for durable replay", async () => {
    const tool = createStartAgentTool(testApp(), PARENT, vi.fn(), {
      cost: { owner: "none" },
      modelId: testApp().config.bot.fastModelId,
    });

    await expect(
      tool.execute!(
        tool.prepareArguments({ task: "Investigate the failing checks." }),
        {},
      ),
    ).rejects.toBeInstanceOf(ToolInputError);
  });
});
