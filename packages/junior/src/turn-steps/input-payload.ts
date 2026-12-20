import {
  actorSchema,
  destinationSchema,
  replyAttributionSchema,
} from "@sentry/junior-plugin-api";
import * as z from "zod";
import { artifactCommentsSchema } from "@/artifacts/comments";
import { isEncryptedSecret } from "@/chat/encryption/secret";
import { TURN_SCOPED_PAYLOAD_FIELD } from "@/core/turn/inbox";
import {
  INPUT_MESSAGE_PAYLOAD_FIELD,
  inputMessageSchema,
} from "@/core/turn/input-messages";
import { messageAttachmentSchema } from "@/chat/attachments/input";
import { automationSkillNameSchema } from "@/automations/task";
import { agentTypeSchema } from "@/chat/child-agents/agent-types";
import {
  credentialContextSchema,
  credentialSubjectSchema,
} from "@/chat/credentials/context";
import {
  eventTaskFactsSchema,
  watchCreatorSchema,
} from "@/chat/events/watch-creator";

export const answerDestinationsSchema = z
  .array(
    z
      .object({ destination: destinationSchema, key: z.string().min(1) })
      .strict(),
  )
  .optional();

const slackFileSchema = z
  .object({
    type: z.enum(["image", "file", "video", "audio"]),
    url: z.string().optional(),
    name: z.string().optional(),
    mimeType: z.string().optional(),
    size: z.number().optional(),
    width: z.number().optional(),
    height: z.number().optional(),
    fetchMetadata: z.record(z.string(), z.string()).optional(),
  })
  .strict();

export type SlackFile = z.output<typeof slackFileSchema>;

export const turnInputPayloadSchema = z
  .object({
    text: z.string(),
    slackFiles: z.array(slackFileSchema).min(1).optional(),
    storedAttachments: z.array(messageAttachmentSchema).min(1).optional(),
    artifactComments: artifactCommentsSchema.optional(),
    actor: actorSchema,
    receivedAtMs: z.number().finite().optional(),
    runtimeInput: z
      .object({ text: z.string().min(1), requestText: z.string().optional() })
      .strict()
      .optional(),
    credentialSubject: credentialSubjectSchema.optional(),
    authorIsBot: z.literal(true).optional(),
    slackChannel: z
      .object({
        name: z.string().optional(),
        visibility: z.enum(["public", "private"]).optional(),
        channelType: z.enum(["channel", "group", "mpim", "im"]).optional(),
        topic: z.string().optional(),
        description: z.string().optional(),
        botUserId: z.string().optional(),
      })
      .strict()
      .optional(),
    answerDestinations: answerDestinationsSchema,
    automationSkill: automationSkillNameSchema.optional(),
    replyAttribution: replyAttributionSchema.optional(),
    slackReceipt: z.literal(true).optional(),
    watch: z
      .object({ creator: watchCreatorSchema, task: eventTaskFactsSchema })
      .strict()
      .optional(),
    eventTask: z
      .object({ watchId: z.string().min(1), facts: eventTaskFactsSchema })
      .strict()
      .optional(),
    parentMessage: z
      .object({
        parentToolCallId: z.string().min(1),
        agentType: agentTypeSchema.optional(),
        fork: z.literal(true).optional(),
        credentialContext: credentialContextSchema.optional(),
      })
      .strict()
      .optional(),
    [TURN_SCOPED_PAYLOAD_FIELD]: z
      .object({
        slackActionToken: z
          .string()
          .refine(isEncryptedSecret, "must be an encryption envelope")
          .optional(),
      })
      .strict()
      .optional(),
    [INPUT_MESSAGE_PAYLOAD_FIELD]: inputMessageSchema.optional(),
    compat__message: z
      .object({
        authorIdentityId: z.string().min(1).optional(),
        meta: z.record(z.string(), z.unknown()).optional(),
      })
      .strict()
      .optional(),
    compat__messageMeta: z.record(z.string(), z.unknown()).optional(),
    compat__heldMessageMeta: z.record(z.string(), z.unknown()).optional(),
    compat__messageId: z.string().min(1).optional(),
    compat__slackText: z.string().optional(),
    agentUpdate: z
      .object({
        senderThreadId: z.string().min(1),
        senderTurnId: z.string().min(1),
        stopped: z.literal(true).optional(),
      })
      .strict()
      .optional(),
  })
  .strict()
  .refine(
    ({ text, slackChannel, slackFiles, storedAttachments, artifactComments }) =>
      text !== "" ||
      slackChannel ||
      slackFiles ||
      storedAttachments ||
      artifactComments,
    { message: "An input needs text, files, or comments" },
  );

export const slackInputPayloadSchema = z.object({
  compat__slackText: z.string(),
});

export type TurnInputPayload = z.output<typeof turnInputPayloadSchema>;
