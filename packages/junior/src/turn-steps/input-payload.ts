// What the host writes in each inbox row of a core Turn. Core stores the
// payload and does not read it; the host reads it to build the prompt and
// the tools of each step.
import { actorSchema, destinationSchema } from "@sentry/junior-plugin-api";
import * as z from "zod";
import { credentialSubjectSchema } from "@/chat/credentials/context";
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

/** Parses the payload of an inbox row that the host wrote. */
export const turnInputPayloadSchema = z
  .object({
    // A Slack message that only shares a link or a message can have no text
    // of its own, only `linkPreviewText`.
    text: z.string(),
    // The previews that Slack added for the links and shared messages of a
    // Slack input. Other sites and people wrote them, so the prompt shows
    // them apart from `text`.
    linkPreviewText: z.string().min(1).optional(),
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
    // A Watch Event's Watch: who set it and the Event's task facts, as main's
    // `readTurnWatch` reads them from the mailbox message.
    watch: z
      .object({ creator: watchCreatorSchema, task: eventTaskFactsSchema })
      .strict()
      .optional(),
  })
  .strict()
  .refine((payload) => payload.text.length > 0 || !!payload.linkPreviewText, {
    message: "An input needs text or link previews",
  });

/** The payload of an inbox row that the host writes and reads. */
export type TurnInputPayload = z.output<typeof turnInputPayloadSchema>;
