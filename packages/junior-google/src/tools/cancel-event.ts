import {
  definePluginTool,
  pluginToolOutputSchema,
} from "@sentry/junior-plugin-api";
import * as z from "zod";
import { eventGuardian } from "../calendar/event-audience";
import {
  googleApiError,
  googleApiRequest,
  timeZoneSchema,
  type GoogleToolContext,
} from "../google-api";
import {
  ownEventIdSchema,
  ownEventOutputFields,
  ownEventResult,
  readOwnEventForRequester,
} from "../calendar/events";

const inputSchema = z
  .object({
    event_id: ownEventIdSchema,
    time_zone: timeZoneSchema,
  })
  .strict();

const outputSchema = pluginToolOutputSchema
  .extend({
    target: z.literal("cancelCalendarEvent"),
    cancelled: z
      .boolean()
      .describe(
        "False when the event was already cancelled before this call. Event details are then missing.",
      ),
    ...ownEventOutputFields,
  })
  .partial({ attendees: true, end: true, label: true, start: true });

export const cancelCalendarEventTool = definePluginTool({
  annotations: {
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: true,
    readOnlyHint: false,
  },
  description:
    "Cancel a Google Calendar event organized by your own Google account. Google removes it from every attendee's calendar and emails them a cancellation. Only people invited to the event can ask to cancel it. You cannot cancel events other people organize. For a repeating event, an occurrence id cancels only that occurrence; its series_event_id cancels every occurrence. Confirm which event, and for a repeating event whether one occurrence or the series, unless the requester already made it clear.",
  inputSchema,
  describeProposal(input) {
    return `Cancel Google Calendar event ${input.event_id} organized by the connected Google account. Google emails every attendee a cancellation.`;
  },
  guardian: async (input, ctx) => await eventGuardian(input.event_id, ctx),
  outputSchema,
  async execute(input, _options, ctx: GoogleToolContext) {
    const timeZone = input.time_zone ?? (await ctx.users.resolveTimezone());
    const read = await readOwnEventForRequester(ctx, input.event_id, "cancel");
    if (read.status === "cancelled") {
      return {
        target: "cancelCalendarEvent" as const,
        cancelled: false,
        event_id: read.eventId,
      };
    }
    const { event, path } = read;
    const result = {
      target: "cancelCalendarEvent" as const,
      ...ownEventResult(event, timeZone, ctx.accountEmail, "changed"),
    };

    const response = await googleApiRequest(ctx, {
      operation: "google.calendar.event.delete",
      path,
      query: { sendUpdates: "all" },
    });
    if (response.status !== 204 && response.status !== 410) {
      throw googleApiError("google.calendar.event.delete", response);
    }
    return { ...result, cancelled: response.status === 204 };
  },
});
