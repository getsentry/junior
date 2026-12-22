import type { SignedInOperation } from "@/api/operation";
import { clearInboxWakesOperation } from "./operations/clear-inbox-wakes";
import { countInboxItemsOperation } from "./operations/count-inbox-items";
import { getInboxItemOperation } from "./operations/get-inbox-item";
import { getInboxSnoozeResourceOperation } from "./operations/get-inbox-snooze-resource";
import { listWaitingThreadsOperation } from "./operations/list-waiting-threads";
import { markInboxItemReadOperation } from "./operations/mark-inbox-item-read";
import { searchInboxItemsOperation } from "./operations/search-inbox-items";
import { snoozeInboxRowOperation } from "./operations/snooze-inbox-row";
import { wakeInboxRowOperation } from "./operations/wake-inbox-row";

export const inboxOperations: readonly SignedInOperation[] = [
  searchInboxItemsOperation,
  countInboxItemsOperation,
  listWaitingThreadsOperation,
  getInboxItemOperation,
  markInboxItemReadOperation,
  snoozeInboxRowOperation,
  getInboxSnoozeResourceOperation,
  wakeInboxRowOperation,
  clearInboxWakesOperation,
];
