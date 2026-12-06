/** Own the Conversation operations. */
import * as z from "zod";
import { mcpConversationIdSchema } from "../mcp/conversation";
import { defineOperation } from "../operation";
import {
  archiveConversationBodySchema,
  archiveConversationResponseSchema,
  archiveDoneConversationsResponseSchema,
  conversationAutoArchiveSchema,
} from "../schema/conversation-archive";
import {
  cancelConversationPendingMessagesBodySchema,
  cancelConversationPendingMessagesResponseSchema,
} from "../schema/conversation-pending-messages";
import {
  pinConversationBodySchema,
  pinConversationResponseSchema,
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
import { pinConversation } from "./pin";
import { reportConversationRead } from "./read-position";
import { renameConversation } from "./rename";
import {
  setConversationSpaceForViewer,
  setConversationSpaceRootForViewer,
} from "./space";
import { stopConversationTurnForViewer } from "./stop";
import { leaveConversation, setConversationSubscription } from "./subscription";

// The route param, which MCP takes as an input field.
const conversationIdInput = { conversationId: mcpConversationIdSchema };

const writeAnnotations = {
  destructiveHint: false,
  idempotentHint: true,
  readOnlyHint: false,
};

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

/** Every Conversation operation, for the MCP server. */
export const conversationOperations = [
  cancelQueuedMessagesOperation,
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
