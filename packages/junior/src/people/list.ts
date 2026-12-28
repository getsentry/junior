import type { BaseContext } from "@/base-context";
import { createCachedReport } from "@/reporting/cached-report";
import { readPeopleListFromSql } from "./list.query";
import { actorDirectoryReportSchema } from "./schema/person";

export const readPeopleList = createCachedReport({
  freshMs: 15 * 60_000,
  keepMs: 7 * 24 * 60 * 60_000,
  key: "people-list",
  read: (app: Pick<BaseContext, "sql" | "state">) =>
    readPeopleListFromSql(app.sql.db()),
  refreshFailedEvent: "people_list.refresh.failed",
  schema: actorDirectoryReportSchema,
});
