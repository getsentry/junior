// Every model request goes through the app's model stream, which sends the
// system prompt that the request's model session keeps for its history, and
// keeps the request on the AI Gateway provider that served that history.
import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { Context } from "@earendil-works/pi-ai";
import { saveEnabledProviders } from "@/chat/gateway-providers/routing";
import { createCache } from "@/chat/state/cache";
import type { ModelClient } from "@/core/model/client";
import type { WrapModelSend } from "@/turn-steps/compat__cache-warming";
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
async function complete(
  client: ModelClient,
  systemPrompt = "Prompt.",
  first = "Hello.",
) {
  const context: Context = {
    systemPrompt,
    messages: [{ role: "user", content: first, timestamp: 0 }],
  };
  return await client.complete(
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
}

async function send(systemPrompt: string, first = "Hello.") {
  await complete(emulatedModelClient(testApp()), systemPrompt, first);
  return systemPromptOf((await modelCalls()).at(-1));
}

type MessagesBody = { providerOptions?: { gateway?: { only?: string[] } } };

// The stream error that the provider sends when it is overloaded.
const OVERLOADED = {
  type: "error",
  error: { type: "overloaded_error", message: "Overloaded" },
};

// The emulator stands in for the provider, so it reports no AI Gateway
// routing. Each answer here names `served` as the provider that served it,
// as the gateway does in `message_delta`, and `allowed` records the `only`
// list of each request. `overloadAfterOutput` ends an answer with an
// overloaded error after its first text.
function routedClient() {
  const routing = {
    served: "anthropic",
    overloadAfterOutput: false,
    allowed: [] as Array<string[] | undefined>,
  };
  const routed = async (response: Response) => {
    if (!response.ok) return response;
    let events = (await response.text()).split("\n\n");
    if (routing.overloadAfterOutput) {
      const output = events.findIndex((event) =>
        event.startsWith("event: content_block_delta"),
      );
      events = [
        ...events.slice(0, output + 1),
        `event: error\ndata: ${JSON.stringify(OVERLOADED)}`,
        "",
      ];
    }
    const metadata = {
      gateway: { routing: { finalProvider: routing.served } },
    };
    const body = events
      .map((event) =>
        event.startsWith("event: message_delta\n")
          ? event.replace(/^data: (.*)$/m, (_, data: string) => {
              const delta = JSON.parse(data) as Record<string, unknown>;
              const routed = { ...delta, provider_metadata: metadata };
              return `data: ${JSON.stringify(routed)}`;
            })
          : event,
      )
      .join("\n\n");
    const headers = new Headers(response.headers);
    headers.delete("content-length");
    return new Response(body, { status: response.status, headers });
  };
  const wrapSend: WrapModelSend = (base) => (model, context, options) =>
    base(model, context, {
      ...options,
      fetch: async (input, init) => {
        const body = JSON.parse(String(init?.body)) as MessagesBody;
        routing.allowed.push(body.providerOptions?.gateway?.only);
        return await routed(await (options?.fetch ?? fetch)(input, init));
      },
    });
  return { client: emulatedModelClient(testApp(), wrapSend), routing };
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

describe("kept provider", () => {
  it("keeps a history on the provider that served it", async () => {
    await setModelRules([{ reply: [{ type: "text", text: "Hi." }] }]);
    const { client, routing } = routedClient();
    await complete(client);
    await complete(client);
    // A new history has no provider yet.
    await complete(client, "Prompt.", "Summary.");
    expect(routing.allowed).toEqual([undefined, ["anthropic"], undefined]);
  });

  it("stays within the enabled providers", async () => {
    await setModelRules([{ reply: [{ type: "text", text: "Hi." }] }]);
    await createCache(testApp().state, "gateway-served-providers").getOrLoad(
      AGENT_MODEL,
      async () => ({
        value: ["anthropic", "bedrock", "claudeaws"],
        ttlMs: 60 * 60_000,
      }),
    );
    const { client, routing } = routedClient();
    await complete(client);
    await saveEnabledProviders(testApp(), ["anthropic", "bedrock"]);
    await complete(client);
    // The setting leaves out the kept provider, so the setting applies.
    await saveEnabledProviders(testApp(), ["bedrock"]);
    await complete(client);
    expect(routing.allowed).toEqual([undefined, ["anthropic"], ["bedrock"]]);
  });

  it("sends a request to any provider when its provider cannot serve it", async () => {
    await setModelRules([
      { reply: [{ type: "text", text: "Hi." }], times: 1 },
      { error: { status: 503, message: "No provider available" }, times: 1 },
      { reply: [{ type: "text", text: "Hi." }] },
    ]);
    const { client, routing } = routedClient();
    await complete(client);
    routing.served = "claudeaws";
    const reply = await complete(client);
    expect(reply.failure).toBeUndefined();
    // The history now stays on the provider that served it.
    await complete(client);
    expect(routing.allowed).toEqual([
      undefined,
      ["anthropic"],
      undefined,
      ["claudeaws"],
    ]);
  });

  it("sends no request again after output or for an invalid request", async () => {
    await setModelRules([
      { reply: [{ type: "text", text: "Hi." }], times: 2 },
      { ...modelRejected(), times: 1 },
    ]);
    const { client, routing } = routedClient();
    await complete(client);
    routing.overloadAfterOutput = true;
    expect((await complete(client)).failure?.kind).toBe("capacity");
    routing.overloadAfterOutput = false;
    expect((await complete(client)).failure?.kind).toBe("invalid_request");
    expect(routing.allowed).toEqual([undefined, ["anthropic"], ["anthropic"]]);
  });
});
