import type { SignedInOperation } from "@/operations/operation";
import { clearInboxWakesOperation } from "./operations/clear-inbox-wakes";
import { countInboxItemsOperation } from "./operations/count-inbox-items";
import { getInboxItemOperation } from "./operations/get-inbox-item";
import { getInboxSnoozeResourceOperation } from "./operations/get-inbox-snooze-resource";
import { listThreadQuestionsOperation } from "./operations/list-thread-questions";
import { listWaitingThreadsOperation } from "./operations/list-waiting-threads";
import { searchInboxItemsOperation } from "./operations/search-inbox-items";
import { snoozeInboxRowOperation } from "./operations/snooze-inbox-row";
import { wakeInboxRowOperation } from "./operations/wake-inbox-row";

export const inboxOperations: readonly SignedInOperation[] = [
  searchInboxItemsOperation,
  countInboxItemsOperation,
  listThreadQuestionsOperation,
  listWaitingThreadsOperation,
  getInboxItemOperation,
  snoozeInboxRowOperation,
  getInboxSnoozeResourceOperation,
  wakeInboxRowOperation,
  clearInboxWakesOperation,
];
