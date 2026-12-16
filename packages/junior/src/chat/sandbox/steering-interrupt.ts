import { logException } from "@/chat/logging";
import type { SandboxTools } from "@/chat/sandbox/sandbox";

const STEERING_CHECK_INTERVAL_MS = 1_000;

export class SteeringInterruptError extends Error {
  constructor() {
    super("A new message arrived while the command ran");
    this.name = "SteeringInterruptError";
  }
}

export function interruptBashOnSteering(
  tools: SandboxTools,
  hasSteeringInput: () => Promise<boolean>,
): SandboxTools {
  return {
    supports: tools.supports,
    async execute(params) {
      if (params.toolName !== "bash") {
        return await tools.execute(params);
      }
      const steered = new AbortController();
      let checking = false;
      let failureLogged = false;
      const check = async () => {
        if (checking || steered.signal.aborted || params.signal?.aborted) {
          return;
        }
        checking = true;
        try {
          if (await hasSteeringInput()) {
            steered.abort(new SteeringInterruptError());
          }
        } catch (error) {
          if (!failureLogged) {
            failureLogged = true;
            logException(error, "sandbox.bash.steering_check.failed");
          }
        } finally {
          checking = false;
        }
      };
      const timer = setInterval(() => void check(), STEERING_CHECK_INTERVAL_MS);
      timer.unref?.();
      try {
        return await tools.execute({
          ...params,
          signal: params.signal
            ? AbortSignal.any([params.signal, steered.signal])
            : steered.signal,
        });
      } finally {
        clearInterval(timer);
      }
    },
  };
}
