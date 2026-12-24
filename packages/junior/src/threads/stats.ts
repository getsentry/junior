import { createCachedReport } from "@/reporting/cached-report";
import { readThreadStatsFromSql } from "./stats.query";
import { threadStatsReportSchema } from "./schema/stats";

export const readThreadStats = createCachedReport({
  freshMs: 5 * 60_000,
  keepMs: 7 * 24 * 60 * 60_000,
  key: "conversation-stats",
  read: readThreadStatsFromSql,
  refreshFailedEvent: "conversation_stats.refresh.failed",
  schema: threadStatsReportSchema,
});
