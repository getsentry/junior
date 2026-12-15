import * as z from "zod";
import { defineOperation, writeAnnotations } from "@/api/operation";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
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
    space: z
      .string()
      .trim()
      .min(1)
      .nullable()
      .optional()
      .describe(
        "The Space to move the top-level conversation to: its ID, or a dashboard link that ends in /spaces/<id>. null takes it out of its Space. The person must be a member of both Spaces.",
      ),
    delivery_paused: z
      .boolean()
      .optional()
      .describe(
        "true detaches a conversation from its Slack thread, so replies to events stay on the web. false attaches it again.",
      ),
  })
  .strict()
  .refine(
    (input) =>
      input.title !== undefined ||
      input.space !== undefined ||
      input.delivery_paused !== undefined,
    "Set at least one of title, space, or delivery_paused.",
  );

// Space names are not unique, so the agent passes an ID, or the ID at the
// end of a dashboard Space link.
function parseSpaceId(space: string): string {
  const id = space.match(/\/spaces\/([^/?#]+)\/?(?:[?#].*)?$/)?.[1] ?? space;
  const parsed = z.uuid().safeParse(id);
  if (!parsed.success) {
    throw new ToolInputError(
      `"${space}" is not a Space ID or a link to a Space. Ask the person for the Space's link.`,
    );
  }
  return parsed.data;
}

/** Change the title, Space, or Slack Delivery of one Thread. */
export const updateThreadOperation = defineOperation({
  name: "updateThread",
  description:
    "Change one of your conversations for everyone in it: its title, its Space, or whether its Slack replies are paused. Set only the fields to change. The changes apply in the order title, Space, Slack replies. The first one that fails stops the request, and the ones before it stay. Returns the fields that changed.",
  input: updateThreadBodySchema.safeExtend(threadIdInput),
  output: updateThreadResponseSchema,
  annotations: writeAnnotations,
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
        spaceId:
          input.space === undefined || input.space === null
            ? input.space
            : parseSpaceId(input.space),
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
