import type { Destination } from "@sentry/junior-plugin-api";
import type { Delivery } from "@/delivery/deliver";

/** One try of a send, as the recording Delivery saw it. */
export type RecordedSend = { text: string; destination: Destination };

/**
 * A Delivery that records every try of a send. A queued failure makes the
 * next try throw it, after the try is recorded. A held try waits, after it
 * is recorded, until the test releases it.
 */
export function createRecordingDelivery() {
  const sends: RecordedSend[] = [];
  const failures: Error[] = [];
  let hold: { start: () => void; released: Promise<void> } | undefined;
  const delivery: Delivery = {
    send: async ({ text, destination }) => {
      sends.push({ text, destination });
      const held = hold;
      hold = undefined;
      if (held) {
        held.start();
        await held.released;
      }
      const failure = failures.shift();
      if (failure) {
        throw failure;
      }
      return {
        providerMessageId: `message-${sends.length}`,
        // A Slack reply with no thread starts one at its post.
        ...(destination.platform === "slack" && !destination.threadTs
          ? { providerConversationId: `message-${sends.length}` }
          : undefined),
      };
    },
  };
  return {
    delivery,
    sends: () => [...sends],
    failNext: (error: Error) => {
      failures.push(error);
    },
    holdNext: () => {
      let start!: () => void;
      let release!: () => void;
      const started = new Promise<void>((resolve) => {
        start = resolve;
      });
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      hold = { start, released };
      return { started, release };
    },
  };
}
