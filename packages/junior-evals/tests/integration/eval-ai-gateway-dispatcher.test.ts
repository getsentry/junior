import http from "node:http";
import { normalizeContext } from "@earendil-works/pi-ai";
import { afterEach, describe, expect, it } from "vitest";
// The dispatcher sits under the raw Messages stream, so this test calls it.
// oxlint-disable-next-line no-restricted-imports
import { stream as streamAnthropic } from "@earendil-works/pi-ai/api/anthropic-messages";
import type {
  Message as PiAiMessage,
  Model,
} from "@earendil-works/pi-ai/compat";
import { resolveGatewayModel } from "@/chat/pi/gateway-models";
import type { PiMessage } from "@/chat/pi/messages";
import { nextProviderRetry } from "@/chat/services/provider-retry";
import { installEvalAiGatewayDispatcher } from "../../src/eval-ai-gateway-dispatcher";

const openServers = new Set<http.Server>();

async function startStalledServer(sendHeaders = true): Promise<string> {
  const server = http.createServer((_request, response) => {
    if (!sendHeaders) return;
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.flushHeaders();
  });
  openServers.add(server);
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve()),
  );
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Expected a TCP test server address");
  }
  return `http://127.0.0.1:${address.port}`;
}

afterEach(async () => {
  for (const server of openServers) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  openServers.clear();
});

describe("eval AI Gateway dispatcher", () => {
  it("terminates a request that never receives headers", async () => {
    const targetOrigin = await startStalledServer(false);
    const restore = installEvalAiGatewayDispatcher(100, targetOrigin);
    try {
      await expect(fetch(targetOrigin)).rejects.toMatchObject({
        cause: expect.objectContaining({ code: "UND_ERR_HEADERS_TIMEOUT" }),
      });
    } finally {
      await restore();
    }
  });

  it("terminates a response body that stops producing data", async () => {
    const targetOrigin = await startStalledServer();
    const restore = installEvalAiGatewayDispatcher(100, targetOrigin);

    try {
      const response = await fetch(targetOrigin);
      const reader = response.body?.getReader();
      if (!reader) throw new Error("Expected response body reader");

      await expect(reader.read()).rejects.toMatchObject({
        cause: expect.objectContaining({ code: "UND_ERR_BODY_TIMEOUT" }),
      });
    } finally {
      await restore();
    }
  });

  it("turns a stalled Pi stream into resumable provider history", async () => {
    const targetOrigin = await startStalledServer();
    const restore = installEvalAiGatewayDispatcher(100, targetOrigin);
    const userMessage: PiAiMessage = {
      role: "user",
      content: [{ type: "text", text: "help" }],
      timestamp: Date.now(),
    };

    try {
      const stream = streamAnthropic(
        // The gateway serves every model through the Anthropic Messages API.
        resolveGatewayModel(
          "openai/gpt-5.6-sol",
        ) as Model<"anthropic-messages">,
        normalizeContext({ messages: [userMessage] }),
        {
          client: {
            beta: {
              messages: {
                create: () => ({
                  asResponse: async () => await fetch(targetOrigin),
                }),
              },
            },
          } as never,
        },
      );
      const failedAssistant = await stream.result();

      expect(failedAssistant).toMatchObject({
        role: "assistant",
        stopReason: "error",
        errorMessage: "terminated: Body Timeout Error (UND_ERR_BODY_TIMEOUT)",
      });
      expect(
        nextProviderRetry({
          attempt: 0,
          firstDelayMs: 2_000,
          failure: failedAssistant,
          messages: [userMessage as PiMessage, failedAssistant as PiMessage],
        }),
      ).toMatchObject({ delayMs: 2_000, messages: [userMessage as PiMessage] });
    } finally {
      await restore();
    }
  });
});
