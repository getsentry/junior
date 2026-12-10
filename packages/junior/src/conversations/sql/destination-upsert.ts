import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { Destination } from "@sentry/junior-plugin-api";
import { sql } from "drizzle-orm";
import type { ConversationPrivacy } from "@/chat/conversation-privacy";
import type { JuniorDatabase } from "@/db/db";
import { juniorDestinations } from "@/db/schema";
import type { JuniorDestinationKind } from "@/db/schema/destination-kind";
import type { JuniorDestinationVisibility } from "@/db/schema/destinations";

/** One Destination row to insert or refresh. */
export interface DestinationUpsert {
  displayName?: string;
  kind: JuniorDestinationKind;
  metadata?: Record<string, unknown>;
  provider: string;
  providerDestinationId: string;
  providerTenantId?: string | undefined;
  refreshVisibility: boolean;
  visibility: JuniorDestinationVisibility;
}

function localWorkspaceFromConversationId(
  conversationId: string,
): string | undefined {
  const match = /^local:([^:]+):/.exec(conversationId);
  return match?.[1];
}

/** Build the Destination row of a Conversation's Destination, if it has one. */
export function destinationUpsertFromDestination(args: {
  channelName?: string | undefined;
  conversationId?: string;
  destination: Destination | undefined;
  /** Confirmed destination visibility; omit when unavailable. */
  visibility?: ConversationPrivacy;
}): DestinationUpsert | undefined {
  const { destination } = args;
  if (!destination) {
    return undefined;
  }
  if (destination.platform === "slack") {
    const channelId = destination.channelId;
    const channelKind = channelId.startsWith("D")
      ? "dm"
      : channelId.startsWith("G")
        ? "group"
        : "channel";
    return {
      kind: channelKind,
      provider: "slack",
      providerTenantId: destination.teamId,
      providerDestinationId: channelId,
      refreshVisibility: args.visibility !== undefined,
      visibility: args.visibility ?? "unknown",
      ...(args.channelName ? { displayName: args.channelName } : undefined),
      metadata: { platform: "slack" },
    };
  }
  return {
    kind: "local_conversation",
    provider: "local",
    providerTenantId:
      localWorkspaceFromConversationId(destination.conversationId) ??
      localWorkspaceFromConversationId(args.conversationId ?? ""),
    providerDestinationId: destination.conversationId,
    // Match Slack: only refresh when a live visibility signal is present so
    // execution-metadata writes cannot clobber public dashboard roots.
    refreshVisibility: args.visibility !== undefined,
    visibility: args.visibility ?? "direct",
    metadata: { platform: "local" },
  };
}

type DestinationRow = typeof juniorDestinations.$inferSelect;

// Return whether the refresh would keep every column of the stored row but
// `updated_at`, which nothing reads.
function keepsStoredRow(
  stored: DestinationRow,
  destination: DestinationUpsert,
): boolean {
  return (
    stored.provider === destination.provider &&
    stored.providerTenantId === (destination.providerTenantId ?? "") &&
    stored.providerDestinationId === destination.providerDestinationId &&
    stored.kind === destination.kind &&
    (destination.displayName === undefined ||
      stored.displayName === destination.displayName) &&
    (!destination.refreshVisibility ||
      stored.visibility === destination.visibility) &&
    (destination.metadata === undefined ||
      (stored.metadata !== null &&
        isDeepStrictEqual(stored.metadata, destination.metadata)))
  );
}

/**
 * Insert or refresh a Destination row. Returns its id and the visibility that
 * a new root there takes, or null while the Destination's visibility is
 * unknown. A root keeps the first visibility that it gets, so a later change
 * here changes no root. A caller that read the row passes it as `stored`,
 * so a refresh that changes nothing writes nothing.
 */
export async function upsertDestination(
  db: JuniorDatabase,
  destination: DestinationUpsert | undefined,
  nowMs: number,
  stored?: DestinationRow | null,
): Promise<{ id: string; visibility: ConversationPrivacy | null } | undefined> {
  if (!destination) {
    return undefined;
  }
  if (stored && keepsStoredRow(stored, destination)) {
    return {
      id: stored.id,
      visibility: destinationVisibility(stored.visibility),
    };
  }
  const visibilityUpdate = destination.refreshVisibility
    ? sql`excluded.visibility`
    : juniorDestinations.visibility;
  const rows = await db
    .insert(juniorDestinations)
    .values({
      id: randomUUID(),
      provider: destination.provider,
      providerTenantId: destination.providerTenantId ?? "",
      providerDestinationId: destination.providerDestinationId,
      kind: destination.kind,
      parentDestinationId: null,
      displayName: destination.displayName ?? null,
      visibility: destination.visibility,
      metadata: destination.metadata ?? null,
      createdAt: new Date(nowMs),
      updatedAt: new Date(nowMs),
    })
    .onConflictDoUpdate({
      target: [
        juniorDestinations.provider,
        juniorDestinations.providerTenantId,
        juniorDestinations.providerDestinationId,
      ],
      set: {
        kind: sql`excluded.kind`,
        displayName: sql`coalesce(excluded.display_name, ${juniorDestinations.displayName})`,
        // Signal-less writes remain unknown and must not clobber an existing
        // public/private value. Live source signals refresh this field so
        // converted channels converge on the next message.
        visibility: visibilityUpdate,
        metadata: sql`coalesce(excluded.metadata_json, ${juniorDestinations.metadata})`,
        updatedAt: sql`excluded.updated_at`,
      },
    })
    .returning({
      id: juniorDestinations.id,
      visibility: juniorDestinations.visibility,
    });
  const row = rows[0];
  if (!row) {
    return undefined;
  }
  return { id: row.id, visibility: destinationVisibility(row.visibility) };
}

/**
 * The visibility that a root at a Destination takes: public stays public,
 * direct and private are private, and unknown or missing is null.
 */
export function destinationVisibility(
  visibility: JuniorDestinationVisibility | undefined,
): ConversationPrivacy | null {
  if (visibility === undefined || visibility === "unknown") return null;
  return visibility === "public" ? "public" : "private";
}
