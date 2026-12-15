import * as z from "zod";
import { defineOperation, writeAnnotations } from "@/api/operation";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import { SPACE_NAME_MAX_CHARS, spaceNameSchema } from "@/spaces/schema/space";
import {
  updateThreadBodySchema,
  updateThreadResponseSchema,
} from "../schema/update";
import { THREAD_TITLE_MAX_LENGTH, threadTitleSchema } from "../schema/title";
import { THREADS_TOOL_SOURCE } from "../tool-source";
import { updateThread } from "../update";
import { threadIdInput } from "./inputs";

// The agent's input: the body's fields in snake_case, and the Thread,
// which defaults to the Turn's own.
const agentInputSchema = z
  .object({
    thread_id: z
      .string()
      .trim()
      .min(1)
      .optional()
      .describe("The conversation to change. Omit it for this conversation."),
    title: threadTitleSchema
      .optional()
      .describe(
        `New title for everyone in the conversation, up to ${THREAD_TITLE_MAX_LENGTH} characters. The Slack thread does not change.`,
      ),
    space_id: z
      .string()
      .uuid()
      .nullable()
      .optional()
      .describe(
        "ID of the Space to put the top-level conversation in, or null to take it out of its Space. The person must be a member of both Spaces.",
      ),
    space_root: z
      .boolean()
      .optional()
      .describe(
        "true makes a top-level conversation in no Space the root of a new Space. false turns a Space's root back into a plain conversation and deletes the Space's instructions and configuration.",
      ),
    space_name: spaceNameSchema
      .optional()
      .describe(
        `Name of the new Space, up to ${SPACE_NAME_MAX_CHARS} characters. It also becomes the title. Only with space_root true, and not with title.`,
      ),
    delivery_paused: z
      .boolean()
      .optional()
      .describe(
        "true detaches a conversation from its Slack thread, so replies to events stay on the web. false attaches it again.",
      ),
  })
  .strict()
  // The body's rules, with the agent's names, so a bad call can be fixed.
  .superRefine((input, ctx) => {
    const issue = (message: string, path?: string) =>
      ctx.addIssue({ code: "custom", message, path: path ? [path] : [] });
    if (
      input.title === undefined &&
      input.space_id === undefined &&
      input.space_root === undefined &&
      input.delivery_paused === undefined
    ) {
      issue(
        "Set at least one of title, space_id, space_root, or delivery_paused.",
      );
    }
    if (input.space_id !== undefined && input.space_root !== undefined) {
      issue("Set space_id or space_root, not both.", "space_root");
    }
    if (input.space_name !== undefined && input.title !== undefined) {
      issue("Set title or space_name, not both.", "space_name");
    }
    if (input.space_name !== undefined && input.space_root !== true) {
      issue("space_name is only for a new Space, with space_root true.");
    }
  });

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
  agent: {
    exposure: "deferred",
    source: THREADS_TOOL_SOURCE,
    approvalMode: "review",
    viewer: async (context) => {
      const user = (await context.resolveActorIdentity?.())?.user;
      if (!user) {
        throw new ToolInputError(
          "This person has no linked User, so they cannot change a conversation. No change to the call can fix this.",
        );
      }
      return user;
    },
    input: {
      schema: agentInputSchema,
      toInput: (input, context) => ({
        threadId: input.thread_id ?? context.conversationId,
        title: input.title,
        spaceId: input.space_id,
        spaceRoot: input.space_root,
        spaceName: input.space_name,
        deliveryPaused: input.delivery_paused,
      }),
    },
    output: {
      schema: z
        .object({
          title: z.string().optional(),
          space: z
            .object({ id: z.string(), name: z.string() })
            .nullable()
            .optional(),
          delivery_paused: z.boolean().optional(),
        })
        .strict(),
      toOutput: ({ title, space, deliveryPaused }) => ({
        ...(title !== undefined ? { title } : undefined),
        ...(space !== undefined ? { space } : undefined),
        ...(deliveryPaused !== undefined
          ? { delivery_paused: deliveryPaused }
          : undefined),
      }),
    },
    // A conversation is in this organization. A detach also posts a notice
    // in its Slack thread, which already shows its replies.
    guardian: ({ thread_id }) => ({
      target: { ref: thread_id ?? "this Thread", audience: "internal" },
    }),
  },
});
