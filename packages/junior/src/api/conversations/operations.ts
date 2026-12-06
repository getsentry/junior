/** Own the Conversation operations. */
import * as z from "zod";
import { mcpConversationIdSchema } from "../mcp/conversation";
import {
  defineOperation,
  type SignedInOperation,
  readAnnotations,
  writeAnnotations,
} from "../operation";
import { setSentryUser } from "@/chat/logging";
import {
  acceptedConversationMessageSchema,
  createConversationBodySchema,
  createConversationMessageBodySchema,
} from "../schema/conversation-create";
import {
  attachmentUploadSchema,
  createAttachmentUploadBodySchema,
} from "../schema/conversation-attachment-upload";
import {
  conversationCatchUpBodySchema,
  conversationCatchUpSchema,
} from "../schema/conversation-catch-up";
import {
  continueConversationInSlackBodySchema,
  continueConversationInSlackResponseSchema,
} from "../schema/conversation-continue-in-slack";
import { publishConversationResponseSchema } from "../schema/conversation-publish";
import {
  conversationDeliveryBodySchema,
  conversationDeliveryResponseSchema,
} from "../schema/conversation-delivery";
import {
  forkConversationBodySchema,
  forkConversationResponseSchema,
} from "../schema/conversation-fork";
import { conversationOutlineSchema } from "../schema/conversation-outline";
import {
  conversationQuestionsQuerySchema,
  conversationQuestionsReportSchema,
} from "../schema/conversation-questions";
import { conversationChildAgentsReportSchema } from "../schema/child-agent";
import { conversationTodosReportSchema } from "../schema/todos";
import { conversationWatchesReportSchema } from "../schema/watch";
import {
  archiveConversationBodySchema,
  archiveConversationResponseSchema,
  archiveDoneConversationsResponseSchema,
  conversationAutoArchiveSchema,
} from "../schema/conversation-archive";
import {
  cancelConversationPendingMessagesBodySchema,
  cancelConversationPendingMessagesResponseSchema,
  conversationPendingMessagesReportSchema,
  steerConversationPendingMessagesBodySchema,
  steerConversationPendingMessagesResponseSchema,
} from "../schema/conversation-pending-messages";
import {
  pinConversationBodySchema,
  pinConversationResponseSchema,
  reorderPinnedConversationsBodySchema,
  reorderPinnedConversationsResponseSchema,
} from "../schema/conversation-pin";
import {
  renameConversationBodySchema,
  renameConversationResponseSchema,
} from "../schema/conversation-title";
import {
  setConversationSpaceBodySchema,
  setConversationSpaceResponseSchema,
  setConversationSpaceRootBodySchema,
} from "../schema/conversation-space";
import {
  conversationInviteBodySchema,
  conversationInviteResponseSchema,
  conversationLeaveResponseSchema,
  conversationSubscriptionBodySchema,
  conversationSubscriptionResponseSchema,
} from "../schema/conversation-subscription";
import { conversationReadPositionSchema } from "../schema/conversation-read-position";
import { stopConversationTurnResponseSchema } from "../schema/conversation-stop";
import { archiveConversation } from "./archive";
import {
  archiveViewerDoneConversations,
  setConversationAutoArchive,
} from "./auto-archive";
import { cancelConversationPendingMessagesForViewer } from "./cancel-pending-messages";
import { throwApiError } from "../http";
import { createAttachmentUploadForViewer } from "./attachment-uploads";
import { catchUpOnConversation } from "./catch-up";
import { requireConversationChildAgents } from "./child-agents";
import { continueConversationInSlackForViewer } from "./continue-in-slack";
import {
  appendConversationMessageForViewer,
  createConversationForViewer,
} from "./create";
import { setConversationDeliveryForViewer } from "./delivery";
import { publishConversationForViewer } from "./publish";
import { forkConversationForViewer } from "./fork";
import { readConversationOutline } from "./outline";
import { requireConversationPendingMessages } from "./pending-messages";
import { pinConversation, reorderPinnedConversations } from "./pin";
import { requireConversationQuestions } from "./questions";
import { steerConversationPendingMessagesForViewer } from "./steer-pending-messages";
import { requireConversationTodos } from "./todos";
import {
  cancelConversationWatchForViewer,
  requireConversationWatches,
} from "./watches";
import { reportConversationRead } from "./read-position";
import { renameConversation } from "./rename";
import {
  setConversationSpaceForViewer,
  setConversationSpaceRootForViewer,
} from "./space";
import { stopConversationTurnForViewer } from "./stop";
import {
  inviteToConversation,
  leaveConversation,
  setConversationSubscription,
} from "./subscription";

// The route param, which MCP takes as an input field.
const conversationIdInput = { conversationId: mcpConversationIdSchema };

// A read takes only the route param. It ignores other query fields.
const conversationIdOnly = z.object(conversationIdInput);

// Files go to attachment storage first, so a Message body holds only text
// and upload ids.
const MESSAGE_BODY_LIMIT = 262_144;

/** Archive or restore one Conversation, and optionally its children. */
export const archiveConversationOperation = defineOperation({
  name: "archiveConversation",
  description:
    "Archive one of your conversations, or restore it, for everyone in it. Archiving a conversation hides it and its child conversations and stops their running work. A restore fails while a conversation above it is archived. A new message from a person restores the conversation and the archived conversations above it.",
  input: archiveConversationBodySchema.extend(conversationIdInput),
  output: archiveConversationResponseSchema,
  annotations: writeAnnotations,
  run: (viewer, { conversationId, ...body }, services) =>
    archiveConversation(services.app, viewer, conversationId, body, services),
  api: { method: "PATCH", path: "/api/conversations/:conversationId/archive" },
  mcp: { title: "Archive conversation", scope: "conversations:manage" },
});

/** Archive every done Conversation of the viewer once. */
export const archiveDoneConversationsOperation = defineOperation({
  name: "archiveDoneConversations",
  description:
    "Archive all of your conversations whose work is done and that stayed quiet for your auto-archive wait time, once. It skips conversations that anyone pinned or turned auto-archive off for, and conversations that wait on a person. Archive applies to everyone in the conversation.",
  input: z.object({}).strict(),
  output: archiveDoneConversationsResponseSchema,
  annotations: writeAnnotations,
  run: (viewer, _input, services) =>
    archiveViewerDoneConversations(services.app, viewer),
  api: { method: "POST", path: "/api/conversations/archive-done" },
  mcp: { title: "Archive done conversations", scope: "conversations:manage" },
});

/** Pin or unpin one top-level Conversation for the viewer. */
export const pinConversationOperation = defineOperation({
  name: "pinConversation",
  description:
    "Pin one of your top-level conversations, or unpin it. A child conversation cannot be pinned or unpinned; it uses the pin of its root. A pin applies only to you, restores an archived conversation, and keeps auto-archive from archiving it.",
  input: pinConversationBodySchema.extend(conversationIdInput),
  output: pinConversationResponseSchema,
  annotations: writeAnnotations,
  run: (viewer, { conversationId, ...body }, services) =>
    pinConversation(services.app, viewer, conversationId, body),
  api: { method: "PATCH", path: "/api/conversations/:conversationId/pin" },
  mcp: { title: "Pin conversation", scope: "conversations:manage" },
});

/** Rename one Conversation for everyone in it. */
export const renameConversationOperation = defineOperation({
  name: "renameConversation",
  description:
    "Rename one of your conversations for everyone in it. Later turns keep the new title. The Slack thread does not change. Returns the stored title.",
  input: renameConversationBodySchema.extend(conversationIdInput),
  output: renameConversationResponseSchema,
  annotations: writeAnnotations,
  run: (viewer, { conversationId, ...body }, services) =>
    renameConversation(services.app, viewer, conversationId, body),
  api: { method: "PATCH", path: "/api/conversations/:conversationId/title" },
  mcp: { title: "Rename conversation", scope: "conversations:manage" },
});

/** Move the viewer's read position in one Conversation forward. */
export const markConversationReadOperation = defineOperation({
  name: "markConversationRead",
  description:
    "Mark a conversation that you can read as read for you. The read position only moves forward.",
  input: conversationReadPositionSchema.extend(conversationIdInput),
  output: conversationReadPositionSchema,
  annotations: writeAnnotations,
  run: (viewer, { conversationId, ...body }, services) =>
    reportConversationRead(services.app, viewer, conversationId, body),
  api: {
    method: "PUT",
    path: "/api/conversations/:conversationId/read-position",
  },
  mcp: {
    title: "Mark conversation read",
    scope: "conversations:manage",
    input: {
      schema: z
        .object({
          ...conversationIdInput,
          lastReadSeq: z
            .number()
            .int()
            .nonnegative()
            .optional()
            .describe(
              "`seq` of the last message read, from listConversationMessages or getConversation. Omit it to mark every message read.",
            ),
        })
        .strict(),
      // The store cuts a value past the last event to the last event.
      toInput: ({ conversationId, lastReadSeq }) => ({
        conversationId,
        lastReadSeq: lastReadSeq ?? Number.MAX_SAFE_INTEGER,
      }),
    },
  },
});

/** Put one root Conversation in a Space, or make it a one-off. */
export const setConversationSpaceOperation = defineOperation({
  name: "setConversationSpace",
  description:
    "Put one of your top-level conversations in a Space, or pass null to take it out of its Space. You must be a member of the Space that it joins and of the Space that it leaves. Only a public conversation can join a Space. Its child conversations move with it.",
  input: setConversationSpaceBodySchema.extend(conversationIdInput),
  output: setConversationSpaceResponseSchema,
  annotations: writeAnnotations,
  run: (viewer, { conversationId, ...body }, services) =>
    setConversationSpaceForViewer(services.app, viewer, conversationId, body),
  api: { method: "PUT", path: "/api/conversations/:conversationId/space" },
  mcp: { title: "Set conversation Space", scope: "conversations:manage" },
});

/** Make one root Conversation a Space, or turn its Space back. */
export const setConversationSpaceRootOperation = defineOperation({
  name: "setConversationSpaceRoot",
  description:
    "Make one of your top-level conversations that is in no Space the root of a new Space, or turn a Space's root back into a plain conversation. A new Space keeps the conversation's visibility, and its participants become the Space's members. Turning a Space back deletes the Space's instructions and configuration. The conversation and its child conversations stay. Returns the conversation's Space after the change.",
  input: setConversationSpaceRootBodySchema.extend(conversationIdInput),
  output: setConversationSpaceResponseSchema,
  annotations: { ...writeAnnotations, destructiveHint: true },
  run: (viewer, { conversationId, ...body }, services) =>
    setConversationSpaceRootForViewer(
      services.app,
      viewer,
      conversationId,
      body,
    ),
  api: { method: "PUT", path: "/api/conversations/:conversationId/space-root" },
  mcp: { title: "Set conversation Space root", scope: "conversations:manage" },
});

/** Override the viewer's auto-archive default for one Conversation. */
export const setConversationAutoArchiveOperation = defineOperation({
  name: "setConversationAutoArchive",
  description:
    "Turn auto-archive on or off for one of your conversations. This overrides your default for that conversation only.",
  input: conversationAutoArchiveSchema.extend(conversationIdInput),
  output: conversationAutoArchiveSchema,
  annotations: writeAnnotations,
  run: (viewer, { autoArchive, conversationId }, services) =>
    setConversationAutoArchive(
      services.app,
      viewer,
      conversationId,
      autoArchive,
    ),
  api: {
    method: "PATCH",
    path: "/api/conversations/:conversationId/auto-archive",
  },
  mcp: {
    title: "Set conversation auto-archive",
    scope: "conversations:manage",
  },
});

/** The viewer leaves a Conversation. Nobody removes another person. */
export const leaveConversationOperation = defineOperation({
  name: "leaveConversation",
  description:
    "Leave one of your conversations. It leaves your feed and clears your pin. In a private conversation you also lose access, and only another participant can invite you back. A public one stays readable, and you can subscribe again. When nobody else is subscribed, it archives the conversation for everyone.",
  input: z.object(conversationIdInput).strict(),
  output: conversationLeaveResponseSchema,
  annotations: { ...writeAnnotations, destructiveHint: true },
  run: (viewer, { conversationId }, services) =>
    leaveConversation(services.app, viewer, conversationId),
  api: { method: "POST", path: "/api/conversations/:conversationId/leave" },
  mcp: { title: "Leave conversation", scope: "conversations:manage" },
});

/** Subscribe or unsubscribe the viewer. It never changes another person. */
export const setConversationSubscriptionOperation = defineOperation({
  name: "setConversationSubscription",
  description:
    "Subscribe to one of your conversations, or unsubscribe from it. Unsubscribe removes it only from your feed and clears your pin. When nobody else is subscribed, it archives the conversation for everyone. Your next mention of the bot in it subscribes you again.",
  input: conversationSubscriptionBodySchema.extend(conversationIdInput),
  output: conversationSubscriptionResponseSchema,
  annotations: writeAnnotations,
  run: (viewer, { conversationId, ...body }, services) =>
    setConversationSubscription(services.app, viewer, conversationId, body),
  api: {
    method: "PATCH",
    path: "/api/conversations/:conversationId/subscription",
  },
  mcp: {
    title: "Set conversation subscription",
    scope: "conversations:manage",
  },
});

/** Stop the running Turn and every child agent below it. */
export const stopConversationOperation = defineOperation({
  name: "stopConversation",
  description:
    "Stop one of your conversations: its running turn and every child agent below it. Until you send the conversation a message, watch events of it and its child agents are saved to the conversation but start no turn. Messages that wait for the turn are dropped. It starts no new work.",
  input: z.object(conversationIdInput).strict(),
  output: stopConversationTurnResponseSchema,
  annotations: { ...writeAnnotations, destructiveHint: true },
  run: (viewer, { conversationId }, services) =>
    stopConversationTurnForViewer(
      services.app,
      viewer,
      conversationId,
      services,
    ),
  api: { method: "POST", path: "/api/conversations/:conversationId/stop" },
  mcp: { title: "Stop conversation", scope: "conversations:manage" },
});

/** Drop the messages that wait for the running Turn. The Turn continues. */
export const cancelQueuedMessagesOperation = defineOperation({
  name: "cancelQueuedMessages",
  description:
    "Drop the messages that wait for the running turn of one of your conversations. Without a filter, it drops every one. The running turn continues.",
  input:
    cancelConversationPendingMessagesBodySchema.extend(conversationIdInput),
  output: cancelConversationPendingMessagesResponseSchema,
  annotations: { ...writeAnnotations, destructiveHint: true },
  run: (viewer, { conversationId, ...body }, services) =>
    cancelConversationPendingMessagesForViewer(
      services.app,
      viewer,
      conversationId,
      body,
    ),
  api: {
    method: "DELETE",
    path: "/api/conversations/:conversationId/pending-messages",
  },
  mcp: { title: "Cancel queued messages", scope: "conversations:manage" },
});

/** Start a Conversation with the viewer's first Message. */
export const createConversationOperation = defineOperation({
  name: "createConversation",
  description:
    "Start a conversation with your first message. Returns the conversation and the accepted message.",
  input: createConversationBodySchema,
  output: acceptedConversationMessageSchema,
  annotations: { ...writeAnnotations, idempotentHint: false },
  run: (viewer, body, services) =>
    createConversationForViewer(services.app, viewer, body, services),
  api: {
    method: "POST",
    path: "/api/conversations",
    bodyLimit: MESSAGE_BODY_LIMIT,
  },
});

/** Reserve an upload for one file that a later Message attaches. */
export const createAttachmentUploadOperation = defineOperation({
  name: "createAttachmentUpload",
  description:
    "Reserve an upload for one file. Send the file bytes to the upload, then attach its id to a message.",
  input: createAttachmentUploadBodySchema,
  output: attachmentUploadSchema,
  annotations: { ...writeAnnotations, idempotentHint: false },
  run: (viewer, body, services) =>
    createAttachmentUploadForViewer(
      services.app,
      viewer,
      body,
      services.attachmentStorage,
    ),
  api: {
    method: "POST",
    path: "/api/conversations/attachment-uploads",
    bodyLimit: 8_192,
  },
});

/** Send the viewer's Message to one Conversation. */
export const sendConversationMessageOperation = defineOperation({
  name: "sendConversationMessage",
  description:
    "Send a message to one of your conversations. Returns the accepted message.",
  input: createConversationMessageBodySchema.extend(conversationIdInput),
  output: acceptedConversationMessageSchema,
  annotations: { ...writeAnnotations, idempotentHint: false },
  run: (viewer, { conversationId, ...body }, services) =>
    appendConversationMessageForViewer(
      services.app,
      viewer,
      conversationId,
      body,
      services,
      // A dashboard message steers the running Turn, like a Slack mention.
      "interrupt",
    ),
  api: {
    method: "POST",
    path: "/api/conversations/:conversationId/messages",
    bodyLimit: MESSAGE_BODY_LIMIT,
  },
});

/** Move one dashboard Conversation to a Slack thread. */
export const continueConversationInSlackOperation = defineOperation({
  name: "continueConversationInSlack",
  description:
    "Continue one of your dashboard conversations in Slack. Returns where the conversation continues.",
  input: continueConversationInSlackBodySchema.extend(conversationIdInput),
  output: continueConversationInSlackResponseSchema,
  annotations: { ...writeAnnotations, idempotentHint: false },
  run: (viewer, { conversationId, ...body }, services) =>
    continueConversationInSlackForViewer(
      services.app,
      viewer,
      conversationId,
      body,
    ),
  api: {
    method: "POST",
    path: "/api/conversations/:conversationId/continue-in-slack",
  },
});

/** Start a new Conversation from part of another one. */
export const forkConversationOperation = defineOperation({
  name: "forkConversation",
  description:
    "Start a new conversation from a conversation that you can read. Returns the new conversation id.",
  input: forkConversationBodySchema.extend(conversationIdInput),
  output: forkConversationResponseSchema,
  annotations: { ...writeAnnotations, idempotentHint: false },
  run: (viewer, { conversationId, ...body }, services) =>
    forkConversationForViewer(services.app, viewer, conversationId, body),
  api: {
    method: "POST",
    path: "/api/conversations/:conversationId/forks",
    // A Quick question quote is up to 4,000 characters.
    bodyLimit: 32_768,
  },
});

/** Pause or resume Slack Delivery of one Conversation. */
export const setConversationDeliveryOperation = defineOperation({
  name: "setConversationDelivery",
  description:
    "Pause or resume the Slack replies of one of your conversations. Returns the new state.",
  input: conversationDeliveryBodySchema.extend(conversationIdInput),
  output: conversationDeliveryResponseSchema,
  annotations: writeAnnotations,
  run: (viewer, { conversationId, ...body }, services) =>
    setConversationDeliveryForViewer(
      services.app,
      viewer,
      conversationId,
      body,
    ),
  api: {
    method: "PATCH",
    path: "/api/conversations/:conversationId/delivery",
  },
});

/** Make one private root Conversation and its children public. */
export const publishConversationOperation = defineOperation({
  name: "publishConversation",
  description:
    "Make one of your private conversations public, with its child agents. It leaves its Slack thread for good.",
  input: conversationIdOnly,
  output: publishConversationResponseSchema,
  annotations: writeAnnotations,
  run: (viewer, { conversationId }, services) =>
    publishConversationForViewer(services.app, viewer, conversationId),
  api: {
    method: "POST",
    path: "/api/conversations/:conversationId/publish",
  },
});

/** Add a person to one Conversation as a Participant. */
export const inviteToConversationOperation = defineOperation({
  name: "inviteToConversation",
  description:
    "Add a person to one of your conversations. `added` is false when they were already in it.",
  input: conversationInviteBodySchema.extend(conversationIdInput),
  output: conversationInviteResponseSchema,
  annotations: writeAnnotations,
  run: (viewer, { conversationId, ...body }, services) =>
    inviteToConversation(services.app, viewer, conversationId, body),
  api: {
    method: "POST",
    path: "/api/conversations/:conversationId/invites",
  },
});

/** Set the order of the viewer's pinned Conversations. */
export const reorderPinnedConversationsOperation = defineOperation({
  name: "reorderPinnedConversations",
  description: "Set the order of your pinned conversations.",
  input: reorderPinnedConversationsBodySchema,
  output: reorderPinnedConversationsResponseSchema,
  annotations: writeAnnotations,
  run: (viewer, body, services) =>
    reorderPinnedConversations(services.app, viewer, body),
  api: { method: "PUT", path: "/api/conversations/pin-order" },
});

/** Summarize a range of one Conversation for the viewer. */
export const catchUpOnConversationOperation = defineOperation({
  name: "catchUpOnConversation",
  description:
    "Summarize what happened in a range of a conversation that you can read.",
  input: conversationCatchUpBodySchema.extend(conversationIdInput),
  output: conversationCatchUpSchema,
  annotations: { ...readAnnotations, idempotentHint: false },
  run: (viewer, { conversationId, ...range }, services) => {
    // Count catch-up readers in Sentry.
    setSentryUser({ id: viewer.id });
    return catchUpOnConversation(
      services.app,
      viewer,
      conversationId,
      range,
      services.app.config.bot.fastModelId,
    );
  },
  api: {
    method: "POST",
    path: "/api/conversations/:conversationId/catch-up",
  },
});

/** Read the outline of one Conversation. */
export const getConversationOutlineOperation = defineOperation({
  name: "getConversationOutline",
  description: "Read the outline of a conversation that you can read.",
  input: conversationIdOnly,
  output: conversationOutlineSchema,
  annotations: readAnnotations,
  run: async (viewer, { conversationId }, services) => {
    const outline = await readConversationOutline(
      services.app,
      conversationId,
      { viewer },
    );
    if (!outline) throwApiError(404, "Conversation not found.");
    return outline;
  },
  api: { method: "GET", path: "/api/conversations/:conversationId/outline" },
});

/** List the child agents of one Conversation. */
export const listConversationAgentsOperation = defineOperation({
  name: "listConversationAgents",
  description: "List the child agents of a conversation that you can read.",
  input: conversationIdOnly,
  output: conversationChildAgentsReportSchema,
  annotations: readAnnotations,
  run: (viewer, { conversationId }, services) =>
    requireConversationChildAgents(services.app, conversationId, { viewer }),
  api: { method: "GET", path: "/api/conversations/:conversationId/agents" },
});

/** List the active Watches of one Conversation. */
export const listConversationWatchesOperation = defineOperation({
  name: "listConversationWatches",
  description:
    "List the active watches of a conversation that you can read and of its child agents.",
  input: conversationIdOnly,
  output: conversationWatchesReportSchema,
  annotations: readAnnotations,
  run: (viewer, { conversationId }, services) =>
    requireConversationWatches(services.app, conversationId, { viewer }),
  api: { method: "GET", path: "/api/conversations/:conversationId/watches" },
});

/** Stop one Watch of a Conversation. */
export const cancelConversationWatchOperation = defineOperation({
  name: "cancelConversationWatch",
  description: "Stop one watch of one of your conversations.",
  input: z
    .object({ ...conversationIdInput, watchId: z.string().min(1) })
    .strict(),
  output: z.object({}).strict(),
  annotations: { ...writeAnnotations, destructiveHint: true },
  run: async (viewer, { conversationId, watchId }, services) => {
    await cancelConversationWatchForViewer(
      services.app,
      viewer,
      conversationId,
      watchId,
    );
    return {};
  },
  api: {
    method: "DELETE",
    path: "/api/conversations/:conversationId/watches/:watchId",
    status: 204,
  },
});

/** List the To-dos of one Conversation. */
export const listConversationTodosOperation = defineOperation({
  name: "listConversationTodos",
  description: "List the to-dos of a conversation that you can read.",
  input: conversationIdOnly,
  output: conversationTodosReportSchema,
  annotations: readAnnotations,
  run: (viewer, { conversationId }, services) =>
    requireConversationTodos(services.app, conversationId, { viewer }),
  api: { method: "GET", path: "/api/conversations/:conversationId/todos" },
});

/** Read questions of one Conversation by id. */
export const listConversationQuestionsOperation = defineOperation({
  name: "listConversationQuestions",
  description:
    "Read questions of a conversation that you can read, by their ids.",
  input: conversationQuestionsQuerySchema.extend(conversationIdInput),
  output: conversationQuestionsReportSchema,
  annotations: readAnnotations,
  run: (viewer, { conversationId, ids }, services) =>
    requireConversationQuestions(services.app, conversationId, ids, viewer),
  api: {
    method: "GET",
    path: "/api/conversations/:conversationId/questions",
  },
});

/** List the Messages that wait for the running Turn of one Conversation. */
export const listQueuedMessagesOperation = defineOperation({
  name: "listQueuedMessages",
  description:
    "List the messages that wait for the running turn of a conversation that you can read.",
  input: conversationIdOnly,
  output: conversationPendingMessagesReportSchema,
  annotations: readAnnotations,
  run: (viewer, { conversationId }, services) =>
    requireConversationPendingMessages(services.app, conversationId, {
      viewer,
    }),
  api: {
    method: "GET",
    path: "/api/conversations/:conversationId/pending-messages",
  },
});

/** Send waiting Messages into the running Turn now. */
export const steerQueuedMessagesOperation = defineOperation({
  name: "steerQueuedMessages",
  description:
    "Send messages that wait for the running turn of one of your conversations into that turn now.",
  input: steerConversationPendingMessagesBodySchema.extend(conversationIdInput),
  output: steerConversationPendingMessagesResponseSchema,
  annotations: writeAnnotations,
  run: (viewer, { conversationId, ...body }, services) =>
    steerConversationPendingMessagesForViewer(
      services.app,
      viewer,
      conversationId,
      body,
    ),
  api: {
    method: "POST",
    path: "/api/conversations/:conversationId/pending-messages/steer",
  },
});

/** Every Conversation operation. */
export const conversationOperations: readonly SignedInOperation[] = [
  cancelConversationWatchOperation,
  cancelQueuedMessagesOperation,
  catchUpOnConversationOperation,
  continueConversationInSlackOperation,
  createAttachmentUploadOperation,
  createConversationOperation,
  forkConversationOperation,
  getConversationOutlineOperation,
  inviteToConversationOperation,
  listConversationAgentsOperation,
  listConversationQuestionsOperation,
  listConversationTodosOperation,
  listConversationWatchesOperation,
  listQueuedMessagesOperation,
  publishConversationOperation,
  reorderPinnedConversationsOperation,
  sendConversationMessageOperation,
  setConversationDeliveryOperation,
  steerQueuedMessagesOperation,
  archiveConversationOperation,
  archiveDoneConversationsOperation,
  leaveConversationOperation,
  markConversationReadOperation,
  pinConversationOperation,
  renameConversationOperation,
  setConversationAutoArchiveOperation,
  setConversationSpaceOperation,
  setConversationSpaceRootOperation,
  setConversationSubscriptionOperation,
  stopConversationOperation,
];
