/** List the Inbox operations, as REST and MCP see them. */
import type { SignedInOperation } from "@/api/operation";
import { clearInboxWakesOperation } from "./operations/clear-inbox-wakes";
import { countInboxItemsOperation } from "./operations/count-inbox-items";
import { getInboxItemOperation } from "./operations/get-inbox-item";
import { getInboxSnoozeResourceOperation } from "./operations/get-inbox-snooze-resource";
import { listWaitingConversationsOperation } from "./operations/list-waiting-conversations";
import { searchInboxItemsOperation } from "./operations/search-inbox-items";
import { snoozeInboxRowOperation } from "./operations/snooze-inbox-row";
import { wakeInboxRowOperation } from "./operations/wake-inbox-row";

/** Every Inbox operation. Static routes come before `/:id` routes. */
export const inboxOperations: readonly SignedInOperation[] = [
  searchInboxItemsOperation,
  countInboxItemsOperation,
  listWaitingConversationsOperation,
  getInboxItemOperation,
  snoozeInboxRowOperation,
  getInboxSnoozeResourceOperation,
  wakeInboxRowOperation,
  clearInboxWakesOperation,
];
