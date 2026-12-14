import * as z from "zod";
import { defineOperation, writeAnnotations } from "@/api/operation";
import { publishThreadResponseSchema } from "../schema/publish";
import { publishThreadForViewer } from "../viewer-publish";
import { threadIdInput } from "./inputs";

/** Make one private root Conversation and its children public. */
export const publishThreadOperation = defineOperation({
  name: "publishThread",
  description:
    "Make one of your private conversations public, with its child agents. It leaves its Slack thread for good.",
  input: z.object(threadIdInput).strict(),
  output: publishThreadResponseSchema,
  annotations: writeAnnotations,
  run: (viewer, { threadId }, services) =>
    publishThreadForViewer(services.app, viewer, threadId),
  api: {
    method: "POST",
    path: "/api/threads/:threadId/publish",
  },
});
