import type { ConversationStatus, TreeNode } from "../components/types.ts";

interface Moment {
  lead: ConversationStatus;
  audit: ConversationStatus;
  build: ConversationStatus;
  buildTree: ConversationStatus;
  backfill: ConversationStatus;
  signIn: ConversationStatus;
}

/** The example Space tree on the Conversation Status page, at one moment. */
export function space(moment: Moment): TreeNode {
  return {
    title: "Lead: Ship the billing migration",
    detail: "watches CI",
    status: moment.lead,
    children: [
      { title: "Task: Audit the write points", status: moment.audit },
      {
        title: "Thread: Build the migration",
        detail: `its own tree rolls up as ${moment.buildTree}`,
        status: moment.build,
        children: [{ title: "Task: Backfill script", status: moment.backfill }],
      },
      { title: "Task: Connect Sentry", status: moment.signIn },
      {
        title: "Task: Old spike (archived, failed)",
        detail: "left out of every roll-up",
      },
    ],
  };
}
