import { defineOperation, readAnnotations } from "@/api/operation";
import { readLinkObjectType, readObjectLinkTypes } from "@/api/objects/resolve";
import {
  inboxItemCountQuerySchema,
  inboxItemCountSchema,
} from "@/inbox/schema";
import {
  subjectRecordProvider,
  readSubjectLinks,
  subjectKey,
} from "@/inbox/subject-links";
import { countInboxItemsNeedingUserBySubject } from "@/inbox/waiting";
import { countViewerSnoozes } from "@/inbox/snoozes/viewer";

/** Count the Inbox items behind the Inbox badge and entries. */
export const countInboxItemsOperation = defineOperation({
  name: "countInboxItems",
  description:
    "Count the inbox items that wait for you: all of them, the code changes, the decisions, and the To-dos.",
  input: inboxItemCountQuerySchema,
  output: inboxItemCountSchema,
  annotations: readAnnotations,
  run: async (viewer, { include }, { app }) => {
    const db = app.sql.db();
    // One query counts the badge, both bundles, and the Automation alerts.
    // The snoozed count runs only when the request asks for it.
    const [subjects, snoozed] = await Promise.all([
      countInboxItemsNeedingUserBySubject(db, viewer.id),
      include.includes("snoozed") ? countViewerSnoozes(app, viewer) : 0,
    ]);
    // Pull requests count a code change's own asks. A question that cites
    // one is a decision: its subject has no link.
    const links = await readSubjectLinks(
      app,
      db,
      subjects.map((subject) => ({
        subject: { id: subject.subjectId, kind: subject.subjectKind },
      })),
    );
    // The Automations badge counts the alerts that its To do lists.
    let automations = 0;
    const linkTypes = readObjectLinkTypes(app, app.plugins);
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
        subjectRecordProvider(key.kind, app.plugins, "codeChange") ||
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
