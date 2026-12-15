import type {
  ObjectAnnotation,
  ObjectLinkContext,
  PluginObjectLinkDefinition,
} from "@sentry/junior-plugin-api";
import * as z from "zod";
import { readGoogleConfig } from "../config";
import { googleApiError, googleApiRequest, isTimeZone } from "../google-api";
import { formatInterval } from "../calendar/events";
import { GOOGLE_SUBJECT_KINDS } from "../inbox-subjects";
import { htmlSummary } from "./summary";

const EVENT_ID_PATTERN = /^[A-Za-z0-9_]{5,1024}$/;

const eventTimeSchema = z.object({
  date: z.string().optional(),
  dateTime: z.string().optional(),
  timeZone: z.string().optional(),
});

const linkedEventSchema = z.object({
  attendees: z.array(z.object({ email: z.string().optional() })).optional(),
  creator: z.object({ email: z.string().optional() }).optional(),
  description: z.string().optional(),
  end: eventTimeSchema,
  id: z.string(),
  organizer: z.object({ email: z.string().optional() }).optional(),
  start: eventTimeSchema,
  status: z.string().optional(),
  summary: z.string().optional(),
  updated: z.string().optional(),
});

type LinkedEvent = z.infer<typeof linkedEventSchema>;

const CALENDAR_HOSTS = new Set(["calendar.google.com", "www.google.com"]);

function calendarLink(url: URL): URL | undefined {
  if (url.hostname !== "accounts.google.com") return url;
  const link = URL.parse(url.searchParams.get("continue") ?? "");
  return link?.protocol === "https:" && CALENDAR_HOSTS.has(link.hostname)
    ? link
    : undefined;
}

function parseEventLink(url: URL, calendarEmail: string): string | undefined {
  const eid =
    url.searchParams.get("eid")?.replaceAll(" ", "+") ??
    (url.pathname.includes("/eventedit/")
      ? url.pathname.split("/").at(-1)
      : undefined);
  if (!eid) return undefined;
  const [eventId, calendar] = Buffer.from(eid, "base64")
    .toString("utf8")
    .split(" ");
  return eventId &&
    EVENT_ID_PATTERN.test(eventId) &&
    calendar?.toLowerCase() === calendarEmail
    ? eventId
    : undefined;
}

function eventWhen({ start, end }: LinkedEvent): string | undefined {
  if (start.dateTime && end.dateTime) {
    const offset = /[+-]\d{2}:\d{2}$/.exec(start.dateTime)?.[0];
    const timeZone =
      [start.timeZone, offset].find((zone) => zone && isTimeZone(zone)) ??
      "UTC";
    return formatInterval(
      Date.parse(start.dateTime),
      Date.parse(end.dateTime),
      timeZone,
    );
  }
  if (!start.date) return undefined;
  return new Intl.DateTimeFormat("en-US", {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
    weekday: "short",
  }).format(Date.parse(start.date));
}

function viewerIsOnEvent(event: LinkedEvent, viewer: string): boolean {
  return [
    event.organizer?.email,
    event.creator?.email,
    ...(event.attendees ?? []).map((attendee) => attendee.email),
  ].some((email) => email?.toLowerCase() === viewer);
}

const EVENT_READ_TTL_MS = 300_000;

async function readLinkedEvent(
  ctx: ObjectLinkContext,
  url: URL,
  options?: { refresh: true },
): Promise<LinkedEvent | null> {
  const config = readGoogleConfig();
  const link = calendarLink(url);
  const eventId = config && link && parseEventLink(link, config.accountEmail);
  if (!eventId) return null;
  const key = `calendar-event:${eventId}`;
  if (ctx.cacheOnly) {
    return (
      (await ctx.cache.get<LinkedEvent | null>(key, { stale: true })) ?? null
    );
  }
  return await ctx.cache.getOrLoad(
    key,
    async () => ({
      staleIfError: true,
      value: await fetchLinkedEvent(ctx, eventId),
      ttlMs: EVENT_READ_TTL_MS,
    }),
    options,
  );
}

async function fetchLinkedEvent(
  ctx: ObjectLinkContext,
  eventId: string,
): Promise<LinkedEvent | null> {
  const response = await googleApiRequest(ctx, {
    operation: "google.calendar.event.get",
    path: `/calendar/v3/calendars/primary/events/${eventId}`,
  });
  if ([403, 404, 410].includes(response.status)) return null;
  if (response.status !== 200) {
    throw googleApiError("google.calendar.event.get", response);
  }
  const parsed = linkedEventSchema.safeParse(response.body);
  return parsed.success ? parsed.data : null;
}

async function canViewGoogleCalendarLink(
  ctx: ObjectLinkContext,
  url: URL,
): Promise<boolean> {
  if (ctx.cacheOnly) return true;
  const event = await readLinkedEvent(ctx, url, { refresh: true });
  return !!event && viewerIsOnEvent(event, ctx.viewer.email.toLowerCase());
}

async function resolveGoogleCalendarLink(
  ctx: ObjectLinkContext,
  url: URL,
): Promise<ObjectAnnotation | undefined> {
  const event = await readLinkedEvent(ctx, url);
  if (!event) return undefined;
  const title = event.summary?.trim() || "Untitled event";
  return {
    kind: "object",
    objectType: "calendar_event",
    key: event.id,
    subject: { id: event.id, kind: GOOGLE_SUBJECT_KINDS.calendarEvent },
    label: title.slice(0, 80),
    title: title.slice(0, 512),
    url: url.href,
    sourceUpdatedAt: event.updated,
    ...(event.status === "cancelled" ? { status: "cancelled" } : undefined),
    facts: {
      type: "calendar_event",
      summary: htmlSummary(event.description),
      when: eventWhen(event),
    },
  };
}

const CALENDAR_EVENT_FILTERS = [
  { host: "calendar.google.com", path: "/calendar/event" },
  { host: "www.google.com", path: "/calendar/event" },
  { host: "calendar.google.com", pathPattern: "/calendar/r/eventedit/*" },
  { host: "calendar.google.com", pathPattern: "/calendar/u/*/r/eventedit/*" },
];

export const googleCalendarLinks: PluginObjectLinkDefinition = {
  filters: [
    ...CALENDAR_EVENT_FILTERS,
    {
      host: "accounts.google.com",
      path: "/AccountChooser",
      target: { param: "continue", filters: CALENDAR_EVENT_FILTERS },
    },
  ],
  cacheOnlyReads: true,
  canView: canViewGoogleCalendarLink,
  label: (url) => (calendarLink(url) ? "Calendar event" : undefined),
  objectTypes: ["calendar_event"],
  resolve: resolveGoogleCalendarLink,
};
