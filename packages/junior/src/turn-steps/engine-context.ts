import type { StateAdapter } from "chat";
import type { AppContext } from "@/app/context-types";
import { logException, logWarn } from "@/chat/logging";
import type { EngineContext, EngineLogger } from "@/core/engine-context";
import { SERVICE_INSTANCE_ID } from "@/deployment";
import { turnEndTelemetry } from "./turn-end-telemetry";

/**
 * The engine context with the host's own state: main's state adapter, whose
 * identity cache the host's Conversation event writes clear.
 */
export type HostEngineContext = EngineContext & { state: StateAdapter };

/** Writes core's log events with main's logger. */
export const engineLogger: EngineLogger = {
  warn: (event, attributes) => logWarn(event, attributes),
  exception: (error, event, attributes) => {
    logException(error, event, attributes);
  },
};

/** Builds the context that core's Turn engine runs with. */
export function createEngineContext(
  app: Pick<AppContext, "config" | "queue" | "sql" | "state">,
): HostEngineContext {
  return {
    executor: app.sql,
    queue: app.queue,
    state: app.state,
    log: engineLogger,
    // The id that the process's spans carry as `service.instance.id`. The
    // lease epoch, not the owner, fences the writes.
    owner: SERVICE_INSTANCE_ID,
    // The host stops a step at the function's max duration, so the lease ends
    // then too. The queue sends the message again 30 s after that, and the
    // claim of that delivery finds the lease expired.
    leaseMs: app.config.functionMaxDurationSeconds * 1000,
    reportTurnEnded: turnEndTelemetry({ executor: app.sql }, app.config.bot),
    queueSecret: app.config.secrets.juniorSecret,
  };
}
