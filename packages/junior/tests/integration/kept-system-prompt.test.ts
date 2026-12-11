// Every model request goes through the app's model stream, which sends the
// system prompt that the request's model session keeps for its history.
import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { Context } from "@earendil-works/pi-ai";
import {
  emulatedModelClient,
  modelCalls,
  modelRejected,
  setModelRules,
  systemPromptOf,
} from "../fixtures/ai-emulator";
import { AGENT_MODEL } from "../fixtures/ai-gateway";
import { useAppContext } from "../fixtures/app-context";

const testApp = useAppContext();

// A request of one model session, as a deployment with `systemPrompt` sends
// it, with a history that starts with `first`.
async function send(systemPrompt: string, first = "Hello.") {
  const context: Context = {
    systemPrompt,
    messages: [{ role: "user", content: first, timestamp: 0 }],
  };
  await emulatedModelClient(testApp()).complete(
    {
      model: {
        id: AGENT_MODEL,
        reasoning: "none",
        recordContent: false,
        refusalFallbackId: null,
      },
      session: "local:web:kept-system-prompt",
      context,
    },
    new AbortController().signal,
  );
  return systemPromptOf((await modelCalls()).at(-1));
}

describe("kept system prompt", () => {
  it("keeps the first request's system prompt while the cache is warm", async () => {
    await setModelRules([{ reply: [{ type: "text", text: "Hi." }] }]);
    await expect(send("Older prompt.")).resolves.toBe("Older prompt.");
    await expect(send("Newer prompt.")).resolves.toBe("Older prompt.");
    // Compaction replaces the first message, so the cache misses anyway.
    await expect(send("Newer prompt.", "Summary.")).resolves.toBe(
      "Newer prompt.",
    );
  });

  it("keeps no system prompt from a request that failed", async () => {
    await setModelRules([
      { ...modelRejected(), times: 1 },
      { reply: [{ type: "text", text: "Hi." }] },
    ]);
    await send("Older prompt.");
    await expect(send("Newer prompt.")).resolves.toBe("Newer prompt.");
  });

  it("takes the current system prompt when the cache is cold", async () => {
    await setModelRules([{ reply: [{ type: "text", text: "Hi." }] }]);
    await send("Older prompt.");
    vi.useFakeTimers({ now: Date.now() + 10 * 60_000, toFake: ["Date"] });
    onTestFinished(() => void vi.useRealTimers());
    await expect(send("Newer prompt.")).resolves.toBe("Newer prompt.");
  });
});
