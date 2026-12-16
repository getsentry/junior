import { describe, expect, it, vi } from "vitest";
import { createThreadFixture } from "../fixtures/thread";
import {
  ACP_TEST_URL as ACP_URL,
  connectionCookie,
  createAcpTestApp,
  initializeRequest,
} from "../fixtures/acp-http";
import { useAppContext } from "../fixtures/app-context";

const testApp = useAppContext();

async function readSseText(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  until?: string,
): Promise<string> {
  const decoder = new TextDecoder();
  let text = "";
  while (!until || !text.includes(until)) {
    const chunk = await reader.read();
    if (chunk.done) return text;
    text += decoder.decode(chunk.value, { stream: true });
  }
  return text;
}

describe("remote ACP HTTP streams", () => {
  it("hands an SSE stream to the newest request and closes on request abort", async () => {
    const fixture = await createThreadFixture(testApp());
    const { app } = await createAcpTestApp({
      botName: "Marky",
      conversationWorkQueue: () => fixture.queue,
    });
    const initialized = await app.fetch(initializeRequest());
    const connectionId = initialized.headers.get("Acp-Connection-Id");
    if (!connectionId) throw new Error("ACP initialize returned no connection");
    const cookie = connectionCookie(initialized);
    const streamRequest = () =>
      new Request(ACP_URL, {
        method: "GET",
        headers: {
          Accept: "text/event-stream",
          "Acp-Connection-Id": connectionId,
          Cookie: cookie,
        },
      });

    const first = await app.fetch(streamRequest());
    const firstReader = first.body?.getReader();
    if (!firstReader) throw new Error("ACP GET returned no stream body");
    const replacing = await app.fetch(streamRequest());

    expect(first.status).toBe(200);
    expect(replacing.status).toBe(200);
    const replacingReader = replacing.body?.getReader();
    if (!replacingReader) throw new Error("ACP GET returned no stream body");
    const accepted = await app.request(ACP_URL, {
      method: "POST",
      headers: {
        "Acp-Connection-Id": connectionId,
        "Content-Type": "application/json",
        Cookie: cookie,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "unsupported/test",
        params: {},
      }),
    });

    expect(accepted.status).toBe(202);
    await expect(readSseText(replacingReader, '"id":2')).resolves.toContain(
      '"id":2',
    );
    await expect(readSseText(firstReader)).resolves.not.toContain('"id":2');
    await replacingReader.cancel();

    const requestAbort = new AbortController();
    const aborted = await app.fetch(
      new Request(streamRequest(), { signal: requestAbort.signal }),
    );
    expect(aborted.status).toBe(200);
    const reader = aborted.body?.getReader();
    if (!reader) throw new Error("ACP GET returned no stream body");

    requestAbort.abort();

    await expect(reader.closed).resolves.toBeUndefined();
    reader.releaseLock();
  });

  it("closes an SSE stream after it loses its shared lease", async () => {
    const fixture = await createThreadFixture(testApp());
    const { app, context } = await createAcpTestApp({
      botName: "Marky",
      conversationWorkQueue: () => fixture.queue,
    });
    const extendLock = context.state.extendLock.bind(context.state);
    vi.spyOn(context.state, "extendLock").mockImplementation(
      async (lock, ttlMs) =>
        lock.threadId.endsWith(":subscriber")
          ? false
          : await extendLock(lock, ttlMs),
    );
    const initialized = await app.fetch(initializeRequest());
    const connectionId = initialized.headers.get("Acp-Connection-Id");
    if (!connectionId) throw new Error("ACP initialize returned no connection");
    const cookie = connectionCookie(initialized);
    const stream = await app.request(ACP_URL, {
      method: "GET",
      headers: {
        Accept: "text/event-stream",
        "Acp-Connection-Id": connectionId,
        Cookie: cookie,
      },
    });
    const reader = stream.body?.getReader();
    if (!reader) throw new Error("ACP GET returned no stream body");

    const accepted = await app.request(ACP_URL, {
      method: "POST",
      headers: {
        "Acp-Connection-Id": connectionId,
        "Content-Type": "application/json",
        Cookie: cookie,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "unsupported/test",
        params: {},
      }),
    });

    expect(accepted.status).toBe(202);
    await expect(readSseText(reader)).resolves.not.toContain('"id":2');
    reader.releaseLock();
  });
});
