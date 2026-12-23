import type { StateAdapter } from "chat";
import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import { logException, logWarn } from "@/chat/logging";
import {
  engineQueue,
  type EngineContext,
  type EngineLogger,
  type RecordTurnEnd,
} from "@/core/engine-context";
import type { BackgroundCompactionQueue } from "@/chat/compaction/background-compaction-queue";
import { SERVICE_INSTANCE_ID } from "@/deployment";
import { recordThreadInputsTaken } from "@/threads/sql/input-messages";
import { recordThreadTurnsChanged } from "@/threads/sql/stored-status";
import {
  requestAfterTurnEnded,
  type TurnBackgroundCompactionDeps,
} from "./background-compaction";
import { recordAgentUpdate } from "./agent-update";
import { recordCreatedObjectNote } from "./created-object-note";
import { recordFailureNotice } from "./failure-notice";
import { recordRunAnswerRows } from "./run-answer";
import { countTowardAutomatedTurnLimit } from "./automated-turn-limit";
import { engineTracer } from "./tracer";
import { turnEndTelemetry } from "./turn-end-telemetry";
import { turnWakeTopic } from "./wake-topic";

export type HostEngineContext = EngineContext & {
  state: StateAdapter;
  backgroundCompactionQueue?: BackgroundCompactionQueue;
};

export const engineLogger: EngineLogger = {
  warn: (event, attributes) => {
    logWarn(event, attributes);
  },
  exception: (error, event, attributes) => {
    logException(error, event, attributes);
  },
};

export function turnEndRecorder(
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<ThreadsContext, "stores">,
): RecordTurnEnd {
  return async ({ executor }, turn) => {
    const ctx = { executor, state: app.state };
    await recordRunAnswerRows(ctx, turn);
    await recordCreatedObjectNote(ctx, turn);
    await recordFailureNotice(app, ctx, turn);
    await recordAgentUpdate(app, ctx, turn);
    await countTowardAutomatedTurnLimit(app, { executor }, turn);
  };
}

export function createEngineContext(
  app: Pick<BaseContext, "config" | "sql" | "state" | "queue"> &
    Pick<ThreadsContext, "stores">,
  {
    backgroundCompaction,
  }: {
    backgroundCompaction?: {
      app: TurnBackgroundCompactionDeps["app"];
      queue: BackgroundCompactionQueue;
    };
  } = {},
): HostEngineContext {
  const telemetry = turnEndTelemetry(
    { executor: app.sql, app },
    app.config.bot,
  );
  return {
    executor: app.sql,
    queue: engineQueue(
      app.queue,
      turnWakeTopic(app.config.queue.threadWorkTopic),
    ),
    state: app.state,
    log: engineLogger,
    tracer: engineTracer,
    owner: SERVICE_INSTANCE_ID,
    leaseMs: app.config.functionMaxDurationSeconds * 1000,
    recordTurnEnd: turnEndRecorder(app),
    recordTurnsChanged: recordThreadTurnsChanged,
    recordInputsTaken: recordThreadInputsTaken,
    reportTurnEnded: async (report) => {
      await telemetry(report);
      if (backgroundCompaction) {
        await requestAfterTurnEnded(
          { ...backgroundCompaction, bot: app.config.bot },
          { executor: app.sql },
          report,
        );
      }
    },
    queueSecret: app.config.secrets.juniorSecret,
    backgroundCompactionQueue: backgroundCompaction?.queue,
  };
}
