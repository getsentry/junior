import type { Destination } from "@sentry/junior-plugin-api";
import type { Delivery } from "@/delivery/deliver";

export type RecordedSend = { text: string; destination: Destination };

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
