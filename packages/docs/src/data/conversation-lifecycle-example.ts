import type { ConversationStatus, TreeNode } from "../components/types.ts";

interface Moment {
  lead: ConversationStatus;
  signIn: ConversationStatus;
  backfill: ConversationStatus;
  audit: ConversationStatus;
}

/** The example Space tree on the Conversation Lifecycle page, at one moment. */
export function space(moment: Moment): TreeNode {
  return {
    title: "Lead: Ship the billing migration",
    status: moment.lead,
    children: [
      { title: "Task: Connect Sentry", status: moment.signIn },
      { title: "Task: Backfill script", status: moment.backfill },
      { title: "Task: Audit the write points", status: moment.audit },
    ],
  };
}
