// What the host writes in each inbox row of a core Turn. Core stores the
// payload and does not read it; the host reads it to build the prompt and
// the tools of each step.
import {
  actorSchema,
  destinationSchema,
  replyAttributionSchema,
} from "@sentry/junior-plugin-api";
import * as z from "zod";
import { artifactCommentsSchema } from "@/artifacts/comments";
import { isEncryptedSecret } from "@/chat/encryption/secret";
import { TURN_SCOPED_PAYLOAD_FIELD } from "@/core/turn/inbox";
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

/**
 * Where a gated Turn's `reply` answer goes, in order, keyed by
 * `exactDestinationKey`: an Automation run's outcomes, or for an Event the
 * Conversation's Location. Only gated inputs from before it have none.
 */
export const answerDestinationsSchema = z
  .array(
    z
      .object({ destination: destinationSchema, key: z.string().min(1) })
      .strict(),
  )
  .optional();

/**
 * A Slack file of an input: the fields of the chat SDK's attachment that main's
 * Slack worker reads, with no bytes and no fetcher. The step downloads it.
 */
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

/** A Slack file of an input, as ingress saves it. */
export type SlackFile = z.output<typeof slackFileSchema>;

/** Parses the payload of an inbox row that the host wrote. */
export const turnInputPayloadSchema = z
  .object({
    // Empty only for a message with files and no text, as on main.
    text: z.string(),
    // The files of a Slack message, and the uploads of a web message, which
    // the dashboard stored. The step resolves both, as main's worker does.
    slackFiles: z.array(slackFileSchema).min(1).optional(),
    storedAttachments: z.array(messageAttachmentSchema).min(1).optional(),
    // A web message's comments on selections in an artifact's dev preview,
    // which follow its text in the prompt.
    artifactComments: artifactCommentsSchema.optional(),
    actor: actorSchema,
    // When ingress received the message, as main's mailbox `receivedAtMs`.
    // The row's `sent_at` is when its sender sent it. Rows from before this
    // field have none.
    receivedAtMs: z.number().finite().optional(),
    // The prompt input that the runtime wrote in place of `text`, such as an
    // answer's `<question-answer>`. Nobody typed it, so it is not an
    // instruction. `requestText` is what it asks, for plugin prompt hooks.
    runtimeInput: z
      .object({ text: z.string().min(1), requestText: z.string().optional() })
      .strict()
      .optional(),
    // The delegated subject that main gives this input: a creator-mode
    // Automation's, or a timer Watch's that verified at intake.
    credentialSubject: credentialSubjectSchema.optional(),
    // Set only when another app's bot wrote the input, as main's
    // `message.author.isBot === true`. The sign-in gate sends a bot no link.
    authorIsBot: z.literal(true).optional(),
    // A Slack input's live channel facts, which the Turn's step saves on the
    // Conversation as main's Slack Turn does. `visibility` is set only when
    // Slack said what kind of channel it is.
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
    // The skill that an Automation in skill mode names, which its run
    // invokes, as main's dispatch `skill`.
    automationSkill: automationSkillNameSchema.optional(),
    // A plugin dispatch's reply attribution, such as an Automation run's
    // name, which the Turn's replies show as main's do.
    replyAttribution: replyAttributionSchema.optional(),
    // Set when Slack ingress added the processing reaction to this message,
    // as main's does for a mention. The Turn's end settles it.
    slackReceipt: z.literal(true).optional(),
    // A Watch Event's Watch: who set it and the Event's task facts, as main's
    // `readTurnWatch` reads them from the mailbox message.
    watch: z
      .object({ creator: watchCreatorSchema, task: eventTaskFactsSchema })
      .strict()
      .optional(),
    // A Watch Event's Watch id and task facts, which several Events of one
    // Turn share a `<task>` by, as main's `renderEventBatchInputs` does.
    eventTask: z
      .object({ watchId: z.string().min(1), facts: eventTaskFactsSchema })
      .strict()
      .optional(),
    // A parent agent's task or message: the `startAgent` or `messageAgent`
    // call that sent it, the child's Agent type, a fork's mark, and the
    // credentials of the parent's Turn, which the child's Turn acts with.
    parentMessage: z
      .object({
        parentToolCallId: z.string().min(1),
        agentType: agentTypeSchema.optional(),
        fork: z.literal(true).optional(),
        credentialContext: credentialContextSchema.optional(),
      })
      .strict()
      .optional(),
    // Fields that core drops when the input's Turn ends or the input drops.
    [TURN_SCOPED_PAYLOAD_FIELD]: z
      .object({
        // A Slack message's `action_token`, sealed for the message, whose
        // mailbox id is this input's key (`chat/slack/action-token.ts`).
        slackActionToken: z
          .string()
          .refine(isEncryptedSecret, "must be an encryption envelope")
          .optional(),
      })
      .strict()
      .optional(),
    // Compat: main's meta and author Identity of the input's visible
    // message, which main's builders give at intake. Only
    // `compat__inputs-read.ts` and `compat__held-input.ts` read it.
    compat__message: z
      .object({
        authorIdentityId: z.string().min(1).optional(),
        meta: z.record(z.string(), z.unknown()).optional(),
      })
      .strict()
      .optional(),
    // Compat: the meta of an input written before `compat__message`, which
    // named no author Identity of its own.
    compat__messageMeta: z.record(z.string(), z.unknown()).optional(),
    // Compat: main's meta of an Event input's skipped message when a stop or
    // the limit holds it. Only `compat__held-input.ts` reads it.
    compat__heldMessageMeta: z.record(z.string(), z.unknown()).optional(),
    // Compat: main's visible message id of a web input, which the API also
    // returns. Other inputs get `compat__personMessageId`'s own id.
    compat__messageId: z.string().min(1).optional(),
    // Compat: main's pending text of a Slack input, with the raw mentions.
    // `slackInputPayloadSchema` requires it on a Slack input.
    compat__slackText: z.string().optional(),
    // A child agent's reply or message to this Conversation, and the child
    // and its Turn that sent it. It is context, not an instruction of its
    // Actor. `stopped` marks the update that reports the child's stop.
    agentUpdate: z
      .object({
        senderConversationId: z.string().min(1),
        senderTurnId: z.string().min(1),
        stopped: z.literal(true).optional(),
      })
      .strict()
      .optional(),
  })
  .strict()
  .refine(
    // As main, a Slack message with no text, such as a bare mention, still
    // gets a Turn.
    ({ text, slackChannel, slackFiles, storedAttachments, artifactComments }) =>
      text !== "" ||
      slackChannel ||
      slackFiles ||
      storedAttachments ||
      artifactComments,
    { message: "An input needs text, files, or comments" },
  );

/** The fields that the payload of every Slack input has. */
export const slackInputPayloadSchema = z.object({
  compat__slackText: z.string(),
});

/** The payload of an inbox row that the host writes and reads. */
export type TurnInputPayload = z.output<typeof turnInputPayloadSchema>;
