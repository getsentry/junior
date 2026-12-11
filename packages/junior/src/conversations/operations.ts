/** List the Conversation operations, as REST and MCP see them. */
import type { SignedInOperation } from "@/api/operation";
import { archiveConversationsOperation } from "./operations/archive-conversations";
import { cancelConversationWatchOperation } from "./operations/cancel-conversation-watch";
import { cancelQueuedMessagesOperation } from "./operations/cancel-queued-messages";
import { catchUpOnConversationOperation } from "./operations/catch-up-on-conversation";
import { continueConversationInSlackOperation } from "./operations/continue-conversation-in-slack";
import { createAttachmentUploadOperation } from "./operations/create-attachment-upload";
import { createConversationOperation } from "./operations/create-conversation";
import { getConversationOutlineOperation } from "./operations/get-conversation-outline";
import { inviteToConversationOperation } from "./operations/invite-to-conversation";
import { joinConversationOperation } from "./operations/join-conversation";
import { leaveConversationOperation } from "./operations/leave-conversation";
import { listConversationAgentsOperation } from "./operations/list-conversation-agents";
import { listConversationQuestionsOperation } from "./operations/list-conversation-questions";
import { listConversationWatchesOperation } from "./operations/list-conversation-watches";
import { listQueuedMessagesOperation } from "./operations/list-queued-messages";
import { markConversationReadOperation } from "./operations/mark-conversation-read";
import { pinConversationOperation } from "./operations/pin-conversation";
import { publishConversationOperation } from "./operations/publish-conversation";
import { reorderPinnedConversationsOperation } from "./operations/reorder-pinned-conversations";
import { sendConversationMessageOperation } from "./operations/send-conversation-message";
import { setConversationAutoArchiveOperation } from "./operations/set-conversation-auto-archive";
import { startQuickQuestionOperation } from "./operations/start-quick-question";
import { steerQueuedMessagesOperation } from "./operations/steer-queued-messages";
import { stopConversationOperation } from "./operations/stop-conversation";
import { updateConversationOperation } from "./operations/update-conversation";

/** Every Conversation operation. */
export const conversationOperations: readonly SignedInOperation[] = [
  cancelConversationWatchOperation,
  cancelQueuedMessagesOperation,
  catchUpOnConversationOperation,
  continueConversationInSlackOperation,
  createAttachmentUploadOperation,
  createConversationOperation,
  getConversationOutlineOperation,
  inviteToConversationOperation,
  joinConversationOperation,
  listConversationAgentsOperation,
  listConversationQuestionsOperation,
  listConversationWatchesOperation,
  listQueuedMessagesOperation,
  publishConversationOperation,
  reorderPinnedConversationsOperation,
  sendConversationMessageOperation,
  startQuickQuestionOperation,
  steerQueuedMessagesOperation,
  archiveConversationsOperation,
  leaveConversationOperation,
  markConversationReadOperation,
  pinConversationOperation,
  setConversationAutoArchiveOperation,
  stopConversationOperation,
  updateConversationOperation,
];
