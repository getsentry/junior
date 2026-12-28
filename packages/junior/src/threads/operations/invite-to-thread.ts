import { defineOperation, writeAnnotations } from "@/operations/operation";
import {
  threadInviteBodySchema,
  threadInviteResponseSchema,
} from "../schema/participation";
import { inviteToThread } from "../participation";
import { threadIdInput } from "./inputs";

export const inviteToThreadOperation = defineOperation({
  name: "inviteToThread",
  description:
    "Add a person to one of your conversations. `added` is false when they were already in it.",
  input: threadInviteBodySchema.extend(threadIdInput),
  output: threadInviteResponseSchema,
  annotations: writeAnnotations,
  run: (viewer, { threadId, ...body }, services) =>
    inviteToThread(services.app, viewer, threadId, body),
  api: {
    method: "POST",
    path: "/api/threads/:threadId/participants",
  },
});
