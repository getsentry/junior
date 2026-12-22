import * as acp from "@agentclientprotocol/sdk";
import type { Hono } from "hono";
import type { AcpBridge } from "@/cli/acp-bridge/bridge";

type AttachedClient = {
  attached: Promise<void>;
  end: () => void;
  input: WritableStream<Uint8Array>;
  output: ReadableStream<Uint8Array>;
};

export function attachClient(bridge: AcpBridge): AttachedClient {
  let inputController!: ReadableStreamDefaultController<Uint8Array>;
  const bridgeInput = new ReadableStream<Uint8Array>({
    start: (controller) => {
      inputController = controller;
    },
  });
  const fromBridge = new TransformStream<Uint8Array, Uint8Array>();
  return {
    attached: bridge.attach(acp.ndJsonStream(fromBridge.writable, bridgeInput)),
    end: () => {
      try {
        inputController.close();
      } catch {}
    },
    input: new WritableStream<Uint8Array>({
      write: (chunk) => inputController.enqueue(chunk),
    }),
    output: fromBridge.readable,
  };
}

type StreamKind = "connection" | "session";

type CuttableFetch = {
  cut: (kind: StreamKind) => number;
  opened: (kind: StreamKind) => number;
  fetch: typeof globalThis.fetch;
};

export function cuttableFetch(
  app: Hono,
  onPost?: (message: acp.AnyMessage, status: number) => void,
): CuttableFetch {
  const open = new Set<{ cut: () => void; session: boolean }>();
  const openedCount = { connection: 0, session: 0 };
  const streamsOf = (kind: StreamKind) =>
    [...open].filter((entry) => entry.session === (kind === "session"));
  return {
    opened: (kind) => openedCount[kind],
    cut: (kind) => {
      const targets = streamsOf(kind);
      for (const entry of targets) entry.cut();
      return targets.length;
    },
    fetch: async (input, init) => {
      const response = await app.fetch(new Request(input, init));
      if (init?.method === "POST")
        onPost?.(JSON.parse(String(init.body)), response.status);
      if (init?.method !== "GET" || !response.body) return response;
      const reader = response.body.getReader();
      let output!: ReadableStreamDefaultController<Uint8Array>;
      const entry = {
        cut: () => {
          open.delete(entry);
          void reader.cancel().catch(() => undefined);
          try {
            output.close();
          } catch {}
        },
        session: new Headers(init.headers).has("Acp-Session-Id"),
      };
      open.add(entry);
      openedCount[entry.session ? "session" : "connection"] += 1;
      init.signal?.addEventListener("abort", entry.cut, { once: true });
      const body = new ReadableStream<Uint8Array>({
        start: (controller) => {
          output = controller;
        },
        pull: async (controller) => {
          const next = await reader.read().catch(() => ({
            done: true as const,
            value: undefined,
          }));
          try {
            if (next.done) {
              open.delete(entry);
              controller.close();
            } else {
              controller.enqueue(next.value);
            }
          } catch {}
        },
        cancel: async () => {
          open.delete(entry);
          await reader.cancel().catch(() => undefined);
        },
      });
      return new Response(body, {
        headers: response.headers,
        status: response.status,
      });
    },
  };
}
