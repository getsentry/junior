import { createHash, randomUUID } from "node:crypto";
import {
  definePluginTool,
  PluginToolInputError,
  pluginToolOutputSchema,
} from "@sentry/junior-plugin-api";
import * as z from "zod";
import {
  emailListSchema,
  googleApiError,
  googleApiRequest,
  requireAllowedEmails,
  timeZoneSchema,
  withRequester,
  type GoogleToolContext,
} from "../google-api";
import { repeatSchema, recurrenceRule } from "../calendar/recurrence";
import {
  MAX_EVENT_MS,
  ownEventOutputFields,
  ownEventResult,
  ownEventSchema,
} from "../calendar/events";

const inputSchema = z
  .object({
    title: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .describe(
        'Specific title that says who and what, such as "Alice / Bob: Q4 hiring plan". Avoid generic titles such as "Meeting" or "Sync".',
      ),
    description: z
      .string()
      .max(4000)
      .optional()
      .describe(
        "Purpose, agenda, and links attendees need to prepare. Do not include private details the attendees should not see.",
      ),
    location: z
      .string()
      .trim()
      .max(500)
      .optional()
      .describe("Room name or address for an in-person meeting."),
    start: z.iso
      .datetime({ offset: true })
      .describe("Event start, RFC 3339 with offset."),
    end: z.iso
      .datetime({ offset: true })
      .describe("Event end, RFC 3339 with offset."),
    time_zone: timeZoneSchema,
    attendees: emailListSchema(50).describe(
      "Email addresses of required attendees. The tool adds the requester automatically when their email is known.",
    ),
    optional_attendees: emailListSchema(50)
      .default([])
      .describe("Email addresses to invite as optional attendees."),
    repeat: repeatSchema
      .optional()
      .describe("Make a repeating series, such as a weekly 1:1."),
  })
  .strict();

const outputSchema = pluginToolOutputSchema.extend({
  target: z.literal("createCalendarEvent"),
  created: z.boolean(),
  ...ownEventOutputFields,
});

/**
 * Derive a stable Calendar event id from the tool call.
 *
 * Google accepts client ids in base32hex (`a-v`, `0-9`). Hex is a subset, so a
 * retried tool call maps to the same event instead of a duplicate invite.
 */
function calendarEventId(toolCallId: string | undefined): string {
  return createHash("sha256")
    .update(`junior-google:${toolCallId ?? randomUUID()}`)
    .digest("hex")
    .slice(0, 40);
}

/** Create an event on Junior's own calendar and invite the attendees. */
export const createCalendarEventTool = definePluginTool({
  annotations: {
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
    readOnlyHint: false,
  },
  description:
    "Create a Google Calendar event organized by your own Google account and email invites to the attendees. Every event gets a Google Meet link. Guests can edit it in Google Calendar, and you can later change or cancel it. Use after the requester confirms the time, or when they already gave an exact time. Check the time with findMeetingTimes first unless the requester says to book it anyway. Only people in the company's Google Workspace domains can be invited.",
  inputSchema,
  // Only people in the company's Workspace domains can be invited.
  describeProposal(input) {
    const optional = input.optional_attendees.length
      ? ` (optional: ${input.optional_attendees.join(", ")})`
      : "";
    const repeat = input.repeat
      ? `, repeating ${recurrenceRule(input.repeat)}`
      : "";
    return `Create Google Calendar event "${input.title}" from ${input.start} to ${input.end}${repeat} and email invites to ${input.attendees.join(", ") || "the requester"}${optional}.`;
  },
  guardian: async (input) => ({
    target: `new Google Calendar event "${input.title}"`,
    audience: "internal",
  }),
  outputSchema,
  async execute(input, options, ctx: GoogleToolContext) {
    const timeZone = input.time_zone ?? (await ctx.users.resolveTimezone());
    const startMs = Date.parse(input.start);
    const endMs = Date.parse(input.end);
    if (endMs <= startMs) {
      throw new PluginToolInputError("end must be after start.");
    }
    if (endMs - startMs > MAX_EVENT_MS) {
      throw new PluginToolInputError(
        "Events can be at most 8 hours long. Set end at most 8 hours after start.",
      );
    }
    const attendees = await withRequester(ctx, input.attendees);
    const required = new Set(attendees);
    const optionalAttendees = [...new Set(input.optional_attendees)].filter(
      (email) => !required.has(email),
    );
    if (attendees.length + optionalAttendees.length === 0) {
      throw new PluginToolInputError("Invite at least one attendee.");
    }
    requireAllowedEmails(
      [...attendees, ...optionalAttendees],
      ctx.allowedDomains,
    );

    const eventId = calendarEventId(options.toolCallId);
    const response = await googleApiRequest(ctx, {
      body: {
        attendees: [
          ...attendees.map((email) => ({ email })),
          ...optionalAttendees.map((email) => ({ email, optional: true })),
        ],
        conferenceData: {
          createRequest: {
            conferenceSolutionKey: { type: "hangoutsMeet" },
            requestId: eventId,
          },
        },
        ...(input.description ? { description: input.description } : undefined),
        end: { dateTime: input.end, timeZone },
        // Google has no per-guest edit right, so every guest can edit. This
        // lets the requester change the event without asking Junior.
        guestsCanModify: true,
        id: eventId,
        ...(input.location ? { location: input.location } : undefined),
        ...(input.repeat
          ? { recurrence: [recurrenceRule(input.repeat)] }
          : undefined),
        start: { dateTime: input.start, timeZone },
        summary: input.title,
      },
      operation: "google.calendar.event.create",
      path: "/calendar/v3/calendars/primary/events",
      query: {
        conferenceDataVersion: "1",
        sendUpdates: "all",
      },
    });

    let created = true;
    let event = response;
    if (response.status === 409) {
      // A retry of the same tool call already created this event.
      created = false;
      event = await googleApiRequest(ctx, {
        operation: "google.calendar.event.get",
        path: `/calendar/v3/calendars/primary/events/${eventId}`,
      });
      if (event.status !== 200) {
        throw googleApiError("google.calendar.event.get", event);
      }
    } else if (response.status !== 200) {
      throw googleApiError("google.calendar.event.create", response);
    }

    return {
      target: "createCalendarEvent" as const,
      created,
      ...ownEventResult(
        ownEventSchema.parse(event.body),
        timeZone,
        ctx.accountEmail,
        "created",
      ),
    };
  },
});
