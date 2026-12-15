import * as z from "zod";
import { defineOperation, writeAnnotations } from "@/api/operation";
import { SLACK_TOOL_SOURCE } from "@/chat/slack/tool-support/tool-source";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import {
  updateThreadBodySchema,
  updateThreadResponseSchema,
} from "../schema/update";
import { updateThread } from "../update";
import { threadIdInput } from "./inputs";

/** Change the title, Space, or Slack Delivery of one Thread. */
export const updateThreadOperation = defineOperation({
  name: "updateThread",
  description:
    "Change one of your conversations for everyone in it: its title, its Space, whether it is a Space's root, or whether its Slack replies are paused. Set only the fields to change. The changes apply in the order title, Space, Slack replies. The first one that fails stops the request, and the ones before it stay. Returns the fields that changed.",
  input: updateThreadBodySchema.safeExtend(threadIdInput),
  output: updateThreadResponseSchema,
  // spaceRoot false deletes a Space's instructions and configuration.
  annotations: { ...writeAnnotations, destructiveHint: true },
  run: (viewer, { threadId: conversationId, ...body }, services) =>
    updateThread(services.app, viewer, conversationId, body),
  api: { method: "PATCH", path: "/api/threads/:threadId" },
  mcp: { title: "Update conversation", scope: "conversations:manage" },
  // The agent changes only Slack Delivery, and only of this Thread.
  agent: {
    exposure: "deferred",
    source: SLACK_TOOL_SOURCE,
    approvalMode: "review",
    description:
      "Detach this conversation from its Slack thread, or attach it again, when the person asks for it. While detached, replies to events, such as watches, child agents, and automations, stay on the web. The first detach posts a notice with a link in the Slack thread. A mention in the thread attaches it again. Returns whether it is detached.",
    viewer: async (context) => {
      const user = (await context.resolveActorIdentity?.())?.user;
      if (!user) {
        throw new ToolInputError(
          "This person has no linked User, so they cannot detach a conversation. No change to the call can fix this.",
        );
      }
      return user;
    },
    input: {
      schema: z
        .object({
          detached: z
            .boolean()
            .describe(
              "true stops replies to events in the Slack thread. false sends them to the Slack thread again.",
            ),
        })
        .strict(),
      toInput: ({ detached }, context) => ({
        threadId: context.conversationId,
        deliveryPaused: detached,
      }),
    },
    output: {
      schema: z.object({ detached: z.boolean() }).strict(),
      toOutput: ({ deliveryPaused }) => ({ detached: deliveryPaused === true }),
    },
    // The detach notice posts in the Slack thread of this Thread.
    guardian: () => ({
      target: { ref: "Slack thread of this Thread", audience: "internal" },
    }),
  },
});
