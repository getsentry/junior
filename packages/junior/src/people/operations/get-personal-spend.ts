import * as z from "zod";
import { defineOperation, readAnnotations } from "@/api/operation";
import { personalSpendReportSchema } from "../schema/person";
import { readPersonalSpendFromSql } from "../spend.query";

/** Read what the viewer's Turns cost in the last 7 and 30 days. */
export const getPersonalSpendOperation = defineOperation({
  name: "getPersonalSpend",
  description: "Read what your conversations cost in the last 7 and 30 days.",
  input: z.object({}),
  output: personalSpendReportSchema,
  annotations: readAnnotations,
  run: async (viewer, _input, { app }) =>
    await readPersonalSpendFromSql(app.sql.db(), viewer.email),
  api: { method: "GET", path: "/api/people/me/spend" },
});
