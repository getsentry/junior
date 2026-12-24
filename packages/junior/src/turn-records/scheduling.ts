import type { StateAdapter } from "chat";
import type { BaseContext } from "@/base-context";
import { logException, logWarn } from "@/chat/logging";
import {
  engineQueue,
  type EngineContext,
  type EngineLogger,
} from "@/core/engine-context";
import { engineTracer } from "./tracer";
import { turnEndTelemetry } from "./turn-end-telemetry";
import { turnWakeTopic } from "./wake-topic";

export type HostEngineContext = EngineContext & { state: StateAdapter };

type SchedulingContext = Pick<
  HostEngineContext,
  "executor" | "log" | "queue" | "queueSecret" | "state" | "tracer"
> &
  Required<Pick<HostEngineContext, "reportTurnEnded">>;

export const engineLogger: EngineLogger = {
  warn: (event, attributes) => {
    logWarn(event, attributes);
  },
  exception: (error, event, attributes) => {
    logException(error, event, attributes);
  },
};

export function schedulingContext(
  app: Pick<BaseContext, "config" | "sql" | "state" | "queue">,
): SchedulingContext {
  return {
    executor: app.sql,
    log: engineLogger,
    queue: engineQueue(
      app.queue,
      turnWakeTopic(app.config.queue.threadWorkTopic),
    ),
    queueSecret: app.config.secrets.juniorSecret,
    reportTurnEnded: turnEndTelemetry(
      { executor: app.sql, app },
      app.config.bot,
    ),
    state: app.state,
    tracer: engineTracer,
  };
}
