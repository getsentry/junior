import type { ConversationStatus, TreeNode } from "../components/types.ts";

interface Moment {
  root: ConversationStatus;
  signIn: ConversationStatus;
  backfill: ConversationStatus;
  audit: ConversationStatus;
}

export function space(moment: Moment): TreeNode {
  return {
    title: "Space: Ship the billing migration",
    status: moment.root,
    children: [
      { title: "Task: Connect Sentry", status: moment.signIn },
      { title: "Task: Backfill script", status: moment.backfill },
      { title: "Task: Audit the write points", status: moment.audit },
    ],
  };
}
