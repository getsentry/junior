import type { StateAdapter } from "chat";
import type { AppContext } from "@/app/context-types";
import { logException, logWarn } from "@/chat/logging";
import {
  engineQueue,
  type EngineContext,
  type EngineLogger,
  type RecordTurnEnd,
} from "@/core/engine-context";
import type { BackgroundCompactionQueue } from "@/chat/services/background-compaction-queue";
import { SERVICE_INSTANCE_ID } from "@/deployment";
import {
  requestAfterTurnEnded,
  type TurnBackgroundCompactionDeps,
} from "./background-compaction";
import { recordAgentUpdate } from "./agent-update";
import { recordFailureNotice } from "./failure-notice";
import { recordRunAnswerRows } from "./run-answer";
import { countTowardAutomatedTurnLimit } from "./automated-turn-limit";
import { engineTracer } from "./tracer";
import { turnEndTelemetry } from "./turn-end-telemetry";
import { compat__engineLogRecords } from "./compat__engine-telemetry";
import { compat__wakeTopic } from "./compat__wake-topic";

/**
 * The engine context with the host's own state: main's state adapter, whose
 * identity cache the host's Conversation event writes clear, and main's
 * background compaction queue.
 */
export type HostEngineContext = EngineContext & {
  state: StateAdapter;
  backgroundCompactionQueue?: BackgroundCompactionQueue;
};

/** Writes core's log events with main's logger. */
export const engineLogger: EngineLogger = {
  warn: (event, attributes) => {
    for (const record of compat__engineLogRecords(event, attributes)) {
      logWarn(record.event, record.attributes);
    }
  },
  exception: (error, event, attributes) => {
    logException(error, event, attributes);
  },
};

/**
 * The host's facts of a core Turn that completed or failed, written in the
 * commit that ends it: an Automation run's answer rows, a failed Turn's
 * notice, a child agent's update, with its outbox row bound for the parent,
 * and the automated-Turn count with its hold.
 */
export function turnEndRecorder(
  app: Pick<AppContext, "config" | "sql" | "state" | "stores">,
): RecordTurnEnd {
  return async ({ executor }, turn) => {
    const ctx = { executor, state: app.state };
    await recordRunAnswerRows(ctx, turn);
    await recordFailureNotice(app, ctx, turn);
    await recordAgentUpdate(app, ctx, turn);
    await countTowardAutomatedTurnLimit(app, { executor }, turn);
  };
}

/** Builds the context that core's Turn engine runs with. */
export function createEngineContext(
  app: Pick<AppContext, "config" | "queue" | "sql" | "state" | "stores">,
  {
    backgroundCompaction,
  }: {
    /** Unset: core Turns request no background summary. */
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
      compat__wakeTopic(app.config.queue.conversationWorkTopic),
    ),
    state: app.state,
    log: engineLogger,
    tracer: engineTracer,
    // The id that the process's spans carry as `service.instance.id`. The
    // lease epoch, not the owner, fences the writes.
    owner: SERVICE_INSTANCE_ID,
    // The host stops a step at the function's max duration, so the lease ends
    // then too. The queue sends the message again 30 s after that, and the
    // claim of that delivery finds the lease expired.
    leaseMs: app.config.functionMaxDurationSeconds * 1000,
    recordTurnEnd: turnEndRecorder(app),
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
