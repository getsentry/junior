import type { CallOptions } from "./call";
import type { Input } from "./inputs";

export function sendDuringFirstModelRequest(
  inputs: Input[],
): NonNullable<CallOptions["onProgress"]> {
  let sent = false;
  return async (progress, { send }) => {
    if (sent || progress.type !== "model_request") return;
    sent = true;
    for (const input of inputs) {
      // oxlint-disable-next-line no-await-in-loop -- Inputs arrive in order.
      await send(input);
    }
  };
}
