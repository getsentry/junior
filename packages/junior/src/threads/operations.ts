/** List the Conversation operations, as REST and MCP see them. */
import type { SignedInOperation } from "@/api/operation";
import { archiveThreadsOperation } from "./operations/archive-threads";
import { cancelThreadWatchOperation } from "./operations/cancel-thread-watch";
import { cancelQueuedMessagesOperation } from "./operations/cancel-queued-messages";
import { catchUpOnThreadOperation } from "./operations/catch-up-on-thread";
import { continueThreadInSlackOperation } from "./operations/continue-thread-in-slack";
import { createAttachmentUploadOperation } from "./operations/create-attachment-upload";
import { createThreadOperation } from "./operations/create-thread";
import { getThreadOperation } from "./operations/get-thread";
import { getThreadOutlineOperation } from "./operations/get-thread-outline";
import { getThreadStatsOperation } from "./operations/get-thread-stats";
import { inviteToThreadOperation } from "./operations/invite-to-thread";
import { joinThreadOperation } from "./operations/join-thread";
import { leaveThreadOperation } from "./operations/leave-thread";
import { listThreadAgentsOperation } from "./operations/list-thread-agents";
import { listThreadMessagesOperation } from "./operations/list-thread-messages";
import { listThreadQuestionsOperation } from "./operations/list-thread-questions";
import { listThreadWatchesOperation } from "./operations/list-thread-watches";
import { listQueuedMessagesOperation } from "./operations/list-queued-messages";
import { markThreadReadOperation } from "./operations/mark-thread-read";
import { pinThreadOperation } from "./operations/pin-thread";
import { reorderPinnedThreadsOperation } from "./operations/reorder-pinned-threads";
import { searchThreadsOperation } from "./operations/search-threads";
import { sendThreadMessageOperation } from "./operations/send-thread-message";
import { setThreadAutoArchiveOperation } from "./operations/set-thread-auto-archive";
import { startQuickQuestionOperation } from "./operations/start-quick-question";
import { steerQueuedMessagesOperation } from "./operations/steer-queued-messages";
import { stopThreadOperation } from "./operations/stop-thread";
import { updateThreadOperation } from "./operations/update-thread";

/** Every Conversation operation. */
export const threadOperations: readonly SignedInOperation[] = [
  cancelThreadWatchOperation,
  cancelQueuedMessagesOperation,
  catchUpOnThreadOperation,
  continueThreadInSlackOperation,
  createAttachmentUploadOperation,
  createThreadOperation,
  getThreadOperation,
  getThreadOutlineOperation,
  getThreadStatsOperation,
  inviteToThreadOperation,
  joinThreadOperation,
  listThreadAgentsOperation,
  listThreadMessagesOperation,
  listThreadQuestionsOperation,
  listThreadWatchesOperation,
  listQueuedMessagesOperation,
  reorderPinnedThreadsOperation,
  searchThreadsOperation,
  sendThreadMessageOperation,
  startQuickQuestionOperation,
  steerQueuedMessagesOperation,
  archiveThreadsOperation,
  leaveThreadOperation,
  markThreadReadOperation,
  pinThreadOperation,
  setThreadAutoArchiveOperation,
  stopThreadOperation,
  updateThreadOperation,
];
