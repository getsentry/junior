import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import type { RecordTurnEnd } from "@/core/engine-context";
import type { BackgroundCompactionQueue } from "@/chat/compaction/background-compaction-queue";
import { SERVICE_INSTANCE_ID } from "@/deployment";
import { recordThreadInputsTaken } from "@/threads/sql/input-messages";
import { recordThreadTurnsChanged } from "@/threads/sql/stored-status";
import {
  requestAfterTurnEnded,
  type TurnEndCompactionDeps,
} from "./background-compaction";
import { recordAgentUpdate } from "@/chat/child-agents/turn-update";
import { recordCreatedObjectNote } from "./created-object-note";
import { recordFailureNotice } from "./failure-notice";
import { recordRunAnswerRows } from "@/turn-records/run-answer";
import { countTowardAutomatedTurnLimit } from "./automated-turn-limit";
import {
  schedulingContext,
  type HostEngineContext,
} from "@/turn-records/scheduling";

export type TurnEngineContext = HostEngineContext & {
  backgroundCompactionQueue?: BackgroundCompactionQueue;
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
      app: TurnEndCompactionDeps["app"];
      queue: BackgroundCompactionQueue;
    };
  } = {},
): TurnEngineContext {
  const scheduling = schedulingContext(app);
  return {
    ...scheduling,
    owner: SERVICE_INSTANCE_ID,
    leaseMs: app.config.functionMaxDurationSeconds * 1000,
    recordTurnEnd: turnEndRecorder(app),
    recordTurnsChanged: recordThreadTurnsChanged,
    recordInputsTaken: recordThreadInputsTaken,
    reportTurnEnded: async (report) => {
      await scheduling.reportTurnEnded(report);
      if (backgroundCompaction) {
        await requestAfterTurnEnded(
          { ...backgroundCompaction, bot: app.config.bot },
          { executor: app.sql },
          report,
        );
      }
    },
    backgroundCompactionQueue: backgroundCompaction?.queue,
  };
}
