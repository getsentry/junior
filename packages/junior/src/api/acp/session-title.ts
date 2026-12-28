import * as acp from "@agentclientprotocol/sdk";
import { sleep } from "./sleep";
import type { AcpThreads } from "./threads";

const TITLE_POLL_MIN_MS = 250;
const TITLE_POLL_MAX_MS = 2_000;
const TITLE_WAIT_MS = 30_000;

type SessionTitleArgs = {
  conversations: Pick<AcpThreads, "readTitle">;
  emit: (message: acp.AnyMessage) => Promise<boolean>;
  sessionId: string;
};

export async function sendSessionTitle(
  args: SessionTitleArgs,
): Promise<boolean> {
  const title = await args.conversations.readTitle(args.sessionId);
  if (!title) return false;
  await args.emit({
    jsonrpc: "2.0",
    method: acp.methods.client.session.update,
    params: {
      sessionId: args.sessionId,
      update: { sessionUpdate: "session_info_update", title },
    } satisfies acp.SessionNotification,
  });
  return true;
}

export async function sendSessionTitleWhenWritten(
  args: SessionTitleArgs & { signal: AbortSignal },
): Promise<void> {
  const deadline = Date.now() + TITLE_WAIT_MS;
  let delayMs = TITLE_POLL_MIN_MS;
  /* oxlint-disable no-await-in-loop -- Poll until the Turn's end task writes the title. */
  while (!args.signal.aborted) {
    if ((await sendSessionTitle(args)) || Date.now() >= deadline) return;
    await sleep(delayMs, args.signal);
    delayMs = Math.min(delayMs * 2, TITLE_POLL_MAX_MS);
  }
  /* oxlint-enable no-await-in-loop */
}
