import { afterAll, beforeAll } from "vitest";
import {
  startLocalVercelQueueServer,
  type LocalVercelQueueServer,
} from "@/chat/queue/local-server";

export function useAcceptingQueue(): () => string {
  let server: LocalVercelQueueServer | undefined;
  beforeAll(async () => {
    server = await startLocalVercelQueueServer({ consumers: [] });
  });
  afterAll(async () => {
    await server?.close();
  });
  return () => {
    if (!server) {
      throw new Error("The accepting queue exists only while the file runs");
    }
    return server.url.href;
  };
}
