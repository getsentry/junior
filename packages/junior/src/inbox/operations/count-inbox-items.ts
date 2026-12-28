import { defineOperation, readAnnotations } from "@/operations/operation";
import {
  readLinkObjectType,
  readObjectLinkTypes,
} from "@/chat/object-cards/resolve";
import {
  inboxItemCountQuerySchema,
  inboxItemCountSchema,
} from "@/inbox/schema";
import {
  codeChangeSubjectProvider,
  readSubjectLinks,
  subjectKey,
} from "@/chat/plugins/subject-links";
import { countInboxItemsNeedingUserBySubject } from "@/inbox-items/waiting";
import { countViewerSnoozes } from "@/inbox/snoozes/viewer";

export const countInboxItemsOperation = defineOperation({
  name: "countInboxItems",
  description:
    "Count the inbox items that wait for you: all of them, the code changes, the decisions, and the To-dos.",
  input: inboxItemCountQuerySchema,
  output: inboxItemCountSchema,
  annotations: readAnnotations,
  run: async (viewer, { include }, { app }) => {
    const db = app.sql.db();
    const [subjects, snoozed] = await Promise.all([
      countInboxItemsNeedingUserBySubject(db, viewer.id),
      include.includes("snoozed") ? countViewerSnoozes(app, viewer) : 0,
    ]);
    const links = await readSubjectLinks(
      app,
      db,
      subjects.map((subject) => ({
        subject: { id: subject.subjectId, kind: subject.subjectKind },
      })),
    );
    let automations = 0;
    const linkTypes = readObjectLinkTypes(app);
    let codeChanges = 0;
    let decisions = 0;
    let needsViewer = 0;
    let todos = 0;
    for (const subject of subjects) {
      automations += subject.automations;
      needsViewer += subject.total;
      decisions += subject.decisions;
      todos += subject.todos;
      const key = { id: subject.subjectId, kind: subject.subjectKind };
      const url = links.get(subjectKey(key));
      if (
        codeChangeSubjectProvider(key.kind, app.plugins) ||
        (url && readLinkObjectType(app, url, linkTypes) === "code_change")
      ) {
        codeChanges += subject.total;
      }
    }
    return {
      ...(include.includes("automations") ? { automations } : undefined),
      codeChanges,
      decisions,
      needsViewer,
      snoozed,
      todos,
    };
  },
  api: { method: "GET", path: "/api/inbox-items/count" },
});
