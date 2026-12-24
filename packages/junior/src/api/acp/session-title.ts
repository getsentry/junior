import * as acp from "@agentclientprotocol/sdk";
import { sleep } from "./sleep";

const TITLE_POLL_MIN_MS = 250;
const TITLE_POLL_MAX_MS = 2_000;
const TITLE_WAIT_MS = 30_000;

export async function streamSessionTitle(args: {
  emit: (message: acp.AnyMessage) => Promise<boolean>;
  readTitle: (sessionId: string) => Promise<string | undefined>;
  sessionId: string;
  signal: AbortSignal;
  wait: boolean;
}): Promise<void> {
  const deadline = Date.now() + (args.wait ? TITLE_WAIT_MS : 0);
  let delayMs = TITLE_POLL_MIN_MS;
  /* oxlint-disable no-await-in-loop -- Poll until the Turn's end task writes the title. */
  while (!args.signal.aborted) {
    const title = await args.readTitle(args.sessionId);
    if (title) {
      await args.emit({
        jsonrpc: "2.0",
        method: acp.methods.client.session.update,
        params: {
          sessionId: args.sessionId,
          update: { sessionUpdate: "session_info_update", title },
        } satisfies acp.SessionNotification,
      });
      return;
    }
    if (Date.now() >= deadline) return;
    await sleep(delayMs, args.signal);
    delayMs = Math.min(delayMs * 2, TITLE_POLL_MAX_MS);
  }
  /* oxlint-enable no-await-in-loop */
}
