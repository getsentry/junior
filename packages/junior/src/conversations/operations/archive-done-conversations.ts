import * as z from "zod";
import { defineOperation, writeAnnotations } from "@/api/operation";
import { archiveDoneConversationsResponseSchema } from "../schema/archive";
import { archiveViewerDoneConversations } from "../auto-archive";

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
