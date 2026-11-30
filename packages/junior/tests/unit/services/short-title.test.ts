import { getAppContext } from "@/app/context";
import { describe, expect, it, vi } from "vitest";
import {
  fallbackShortTitle,
  generateShortTitle,
  normalizeShortTitle,
  resolveTaskTitle,
} from "@/chat/services/short-title";
import { useAppContext } from "../../fixtures/app-context";

useAppContext();

describe("normalizeShortTitle", () => {
  it("collapses whitespace and caps length", () => {
    expect(normalizeShortTitle("  weekly   digest  ")).toBe("weekly digest");
    expect(normalizeShortTitle("x".repeat(80))).toHaveLength(60);
  });
});

describe("fallbackShortTitle", () => {
  it("uses the first non-empty line", () => {
    expect(
      fallbackShortTitle("\n  Send the weekly project summary\nwith details"),
    ).toBe("Send the weekly project summary");
  });

  it("returns the fallback when source text is empty", () => {
    expect(fallbackShortTitle("   \n  ", "Untitled task")).toBe(
      "Untitled task",
    );
  });
});

describe("generateShortTitle", () => {
  it("returns a normalized model title for task instructions", async () => {
    const completeText = vi.fn(
      async (
        _app: unknown,
        params: { messages: Array<{ content: string }> },
      ) => {
        expect(params.messages[0]?.content).toContain("Task instruction:");
        return { text: "  Weekly project summary.  " };
      },
    );

    await expect(
      generateShortTitle(getAppContext(), {
        completeText: completeText as never,
        cost: { owner: "none" },
        modelId: getAppContext().config.bot.fastModelId,
        kind: "task",
        sourceText: "Send the weekly project summary every Monday",
      }),
    ).resolves.toBe("Weekly project summary.");

    expect(completeText).toHaveBeenCalledOnce();
  });

  it("propagates cancellation instead of treating it as a title fallback", async () => {
    const controller = new AbortController();
    const reason = new Error("turn stopped");
    const completeText = vi.fn(async (_app: unknown, { signal }) => {
      expect(signal).toBe(controller.signal);
      controller.abort(reason);
      throw reason;
    });
    await expect(
      resolveTaskTitle(getAppContext(), {
        completeText: completeText as never,
        cost: { owner: "none" },
        modelId: getAppContext().config.bot.fastModelId,
        instruction: "Post a digest",
        signal: controller.signal,
      }),
    ).rejects.toBe(reason);
  });

  it("returns undefined when generation fails", async () => {
    const completeText = vi.fn(async () => {
      throw new Error("gateway unavailable");
    });

    await expect(
      generateShortTitle(getAppContext(), {
        completeText: completeText,
        cost: { owner: "none" },
        modelId: getAppContext().config.bot.fastModelId,
        kind: "conversation",
        sourceText: "Help me debug this incident",
      }),
    ).resolves.toBeUndefined();
  });
});

describe("resolveTaskTitle", () => {
  it("prefers an explicit title over model generation", async () => {
    const completeText = vi.fn(async () => ({
      text: "Generated title",
    }));

    await expect(
      resolveTaskTitle(getAppContext(), {
        completeText: completeText as never,
        cost: { owner: "none" },
        modelId: getAppContext().config.bot.fastModelId,
        instruction: "Send the weekly project summary",
        title: "  Weekly ops digest  ",
      }),
    ).resolves.toBe("Weekly ops digest");
    expect(completeText).not.toHaveBeenCalled();
  });

  it("falls back to generation when no title is provided", async () => {
    const completeText = vi.fn(async () => ({
      text: "Weekly project summary",
    }));

    await expect(
      resolveTaskTitle(getAppContext(), {
        completeText: completeText as never,
        cost: { owner: "none" },
        modelId: getAppContext().config.bot.fastModelId,
        instruction: "Send the weekly project summary",
      }),
    ).resolves.toBe("Weekly project summary");
    expect(completeText).toHaveBeenCalledOnce();
  });
});
