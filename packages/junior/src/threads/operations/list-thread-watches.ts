import { defineOperation, readAnnotations } from "@/operations/operation";
import { threadWatchesReportSchema } from "@/threads/schema/watch";
import { requireThreadWatches } from "../watches";
import { threadIdOnly } from "./inputs";

export const listThreadWatchesOperation = defineOperation({
  name: "listThreadWatches",
  description:
    "List the active watches of a conversation that you can read and of its child agents.",
  input: threadIdOnly,
  output: threadWatchesReportSchema,
  annotations: readAnnotations,
  run: (viewer, { threadId }, services) =>
    requireThreadWatches(services.app, threadId, { viewer }),
  api: { method: "GET", path: "/api/threads/:threadId/watches" },
});
