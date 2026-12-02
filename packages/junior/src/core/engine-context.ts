// The edges of the Turn engine that the host chooses. The host builds one
// context and passes it in, so core reads no process globals.
import type { StateAdapter } from "chat";
import type { QueueProvider } from "@/chat/queue/provider";
import type { ReportTurnEnded } from "@/core/turn/end-report";
import type { JuniorSqlDatabase } from "@/db/db";

/** What the host gives core: database, queue, state, and config values. */
export interface EngineContext {
  executor: JuniorSqlDatabase;
  queue: QueueProvider;
  /** The state whose identity cache event writes clear. */
  state: StateAdapter;
  /** Names the invocation that holds a Turn's lease. */
  owner: string;
  /** How long a claim holds a Turn's lease. */
  leaseMs: number;
  /** Receives the end of each Turn once, after the commit that ended it. */
  reportTurnEnded?: ReportTurnEnded;
  /** Signs and checks queue messages. Unset means they cannot be signed. */
  queueSecret: string | undefined;
}
