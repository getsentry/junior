import { defineOperation, writeAnnotations } from "@/operations/operation";
import { pinThreadBodySchema, pinThreadResponseSchema } from "../schema/pin";
import { pinThread } from "../pin";
import { threadIdInput } from "./inputs";

export const pinThreadOperation = defineOperation({
  name: "pinThread",
  description:
    "Pin one of your top-level conversations, or unpin it. A child conversation cannot be pinned or unpinned; it uses the pin of its root. A pin applies only to you, restores an archived conversation, and keeps auto-archive from archiving it.",
  input: pinThreadBodySchema.extend(threadIdInput),
  output: pinThreadResponseSchema,
  annotations: writeAnnotations,
  run: (viewer, { threadId, ...body }, services) =>
    pinThread(services.app, viewer, threadId, body),
  api: { method: "PATCH", path: "/api/threads/:threadId/pin" },
  mcp: { title: "Pin conversation", scope: "conversations:manage" },
});
