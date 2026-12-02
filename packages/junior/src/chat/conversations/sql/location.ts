import { destinationVisibility } from "./destination-upsert";
import { fillMissingTreeVisibility } from "./privacy";
import type { Destination } from "@sentry/junior-plugin-api";
import { and, eq, isNull, ne, sql } from "drizzle-orm";
import { locationSchema, type Location } from "@/chat/conversations/location";
import type { SessionSource } from "@/chat/source";
import type { JuniorSqlDatabase } from "@/db/db";
import { juniorConversations, juniorDestinations } from "@/db/schema";
import type { ProviderConversationBinding } from "./bindings";
import { nextDetailVersion } from "./detail-version";

type LocationRow = typeof juniorDestinations.$inferSelect;

/** Build the complete Location for one Conversation SQL write. */
// TODO(dcramer): Remove Destination and SessionSource inputs after every
// Conversation writer supplies Location directly.
export function locationForWrite(args: {
  destination: Destination | undefined;
  destinationId: string | undefined;
  location: Location | undefined;
  sessionSource: SessionSource | undefined;
}): Location | undefined {
  const location = args.location
    ? locationSchema.parse(args.location)
    : undefined;
  const destination =
    args.destination?.platform === "slack" ? args.destination : undefined;
  const source =
    args.sessionSource?.kind === "slack" ? args.sessionSource : undefined;
  if (location) {
    if (
      (destination &&
        (location.id !== args.destinationId ||
          location.teamId !== destination.teamId ||
          location.channelId !== destination.channelId)) ||
      (source &&
        (location.teamId !== source.teamId ||
          location.channelId !== source.channelId))
    ) {
      throw new Error("Conversation Location changed");
    }
    const threadTs =
      location.threadTs ?? destination?.threadTs ?? source?.threadTs;
    return threadTs === location.threadTs
      ? location
      : { ...location, threadTs };
  }
  if (
    destination &&
    source &&
    (destination.teamId !== source.teamId ||
      destination.channelId !== source.channelId)
  ) {
    throw new Error("Conversation Location does not match its session Source");
  }
  if (!destination || !args.destinationId) {
    return undefined;
  }
  const threadTs = destination.threadTs ?? source?.threadTs;
  return locationSchema.parse({
    id: args.destinationId,
    provider: "slack",
    teamId: destination.teamId,
    channelId: destination.channelId,
    ...(threadTs ? { threadTs } : undefined),
  });
}

/** Read one complete Location from SQL. */
export function locationFromRow(
  value: unknown,
  row: LocationRow | null,
  sessionSource: SessionSource | undefined,
): Location | undefined {
  // TODO(dcramer): Remove these destination_id and source_json fallbacks after
  // no deployed writer can omit location_json or its threadTs and a backfill
  // has completed rows that those writers created during deployment.
  if (value !== undefined && value !== null) {
    const location = locationSchema.parse(value);
    const slackSource =
      !location.threadTs &&
      sessionSource?.kind === "slack" &&
      sessionSource.teamId === location.teamId &&
      sessionSource.channelId === location.channelId
        ? sessionSource
        : undefined;
    return slackSource?.threadTs
      ? { ...location, threadTs: slackSource.threadTs }
      : location;
  }
  if (!row || row.provider === "local") {
    return undefined;
  }
  if (row.provider !== "slack") {
    throw new Error("Conversation Location provider is not supported");
  }
  const slackSource =
    sessionSource?.kind === "slack" &&
    sessionSource.teamId === row.providerTenantId &&
    sessionSource.channelId === row.providerDestinationId
      ? sessionSource
      : undefined;
  return locationSchema.parse({
    id: row.id,
    provider: "slack",
    teamId: row.providerTenantId,
    channelId: row.providerDestinationId,
    ...(slackSource?.threadTs ? { threadTs: slackSource.threadTs } : undefined),
  });
}

/**
 * Give a root Conversation with no Location its first one, in the caller's
 * SQL scope. The Location row becomes the Destination of the whole tree, and a
 * tree with no visibility yet takes its visibility. Returns false when the
 * Conversation already has a Location.
 */
export async function setFirstConversationLocation(
  executor: JuniorSqlDatabase,
  args: {
    channelName?: string;
    conversationId: string;
    location: Location;
  },
): Promise<boolean> {
  const location = locationSchema.parse(args.location);
  const db = executor.db();
  const rows = await db
    .update(juniorConversations)
    .set({
      location,
      destinationId: location.id,
      ...(args.channelName ? { channelName: args.channelName } : undefined),
      // A pause belongs to the Location that a published root left. A new
      // Location starts with delivery on.
      deliveryPausedAt: null,
      detailVersion: nextDetailVersion,
    })
    .where(
      and(
        eq(juniorConversations.conversationId, args.conversationId),
        isNull(juniorConversations.parentConversationId),
        isNull(juniorConversations.location),
      ),
    )
    .returning({ conversationId: juniorConversations.conversationId });
  if (rows.length === 0) return false;
  // A child copies its parent's Destination and Location when it is created,
  // so a child created before this move still has the root's old ones.
  await db
    .update(juniorConversations)
    .set({
      location,
      destinationId: location.id,
      detailVersion: nextDetailVersion,
    })
    .where(
      and(
        eq(juniorConversations.rootConversationId, args.conversationId),
        ne(juniorConversations.conversationId, args.conversationId),
      ),
    );
  const [destination] = await db
    .select({ visibility: juniorDestinations.visibility })
    .from(juniorDestinations)
    .where(eq(juniorDestinations.id, location.id));
  const visibility = destinationVisibility(destination?.visibility);
  if (visibility) {
    await fillMissingTreeVisibility(executor, args.conversationId, visibility);
  }
  return true;
}

/** Store a channel-level Location's first bound post as its thread. */
export async function startLocationThread(
  executor: JuniorSqlDatabase,
  binding: ProviderConversationBinding,
): Promise<void> {
  const location = juniorConversations.location;
  await executor
    .db()
    .update(juniorConversations)
    .set({
      location: sql`${location} || jsonb_build_object('threadTs', ${binding.providerConversationId}::text)`,
      detailVersion: nextDetailVersion,
    })
    .where(
      and(
        eq(juniorConversations.conversationId, binding.conversationId),
        sql`${location}->>'provider' = ${binding.provider}`,
        sql`${location}->>'teamId' = ${binding.providerTenantId}`,
        sql`${location}->>'channelId' = ${binding.providerDestinationId}`,
        isNull(sql`${location}->>'threadTs'`),
      ),
    );
}
