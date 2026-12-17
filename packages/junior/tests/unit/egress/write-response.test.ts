import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { writeResponse } from "@/chat/sandbox/docker/egress";

let server: http.Server | undefined;

afterEach(async () => {
  await new Promise<void>((resolve) =>
    server ? server.close(() => resolve()) : resolve(),
  );
  server = undefined;
});

function failingBodyResponse(): Response {
  let sent = false;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (!sent) {
        sent = true;
        controller.enqueue(new TextEncoder().encode("partial"));
        return;
      }
      controller.error(new Error("upstream reset"));
    },
  });
  return new Response(body, { status: 200 });
}

describe("writeResponse", () => {
  it("does not crash the process when the upstream body errors mid-stream", async () => {
    const uncaught: Error[] = [];
    const saved = process.listeners("uncaughtException");
    process.removeAllListeners("uncaughtException");
    process.on("uncaughtException", (error) => uncaught.push(error));
    try {
      server = http.createServer((_req, res) => {
        void writeResponse(failingBodyResponse(), res);
      });
      await new Promise<void>((resolve) =>
        server!.listen(0, "127.0.0.1", resolve),
      );
      const { port } = server.address() as AddressInfo;
      const closed = await new Promise<boolean>((resolve) => {
        const req = http.get({ host: "127.0.0.1", port }, (res) => {
          res.on("error", () => resolve(true));
          res.on("close", () => resolve(true));
          res.resume();
        });
        req.on("error", () => resolve(true));
        req.setTimeout(1500, () => {
          req.destroy();
          resolve(false);
        });
      });
      expect(closed).toBe(true);
      // Let any unhandled stream "error" event reach the process handler.
      await new Promise<void>((resolve) => setImmediate(resolve));
    } finally {
      process.removeAllListeners("uncaughtException");
      for (const listener of saved) process.on("uncaughtException", listener);
    }
    expect(uncaught).toEqual([]);
  });
});
