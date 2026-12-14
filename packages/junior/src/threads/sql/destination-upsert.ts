import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { Destination } from "@sentry/junior-plugin-api";
import { sql } from "drizzle-orm";
import type { ThreadPrivacy } from "@/chat/thread-privacy";
import type { JuniorDatabase } from "@/db/db";
import { juniorDestinations } from "@/db/schema";
import type { JuniorDestinationKind } from "@/db/schema/destination-kind";
import type { JuniorDestinationVisibility } from "@/db/schema/destinations";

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

function localWorkspaceFromThreadId(
  conversationId: string,
): string | undefined {
  const match = /^local:([^:]+):/.exec(conversationId);
  return match?.[1];
}

export function destinationUpsertFromDestination(args: {
  channelName?: string | undefined;
  conversationId?: string;
  destination: Destination | undefined;
  visibility?: ThreadPrivacy;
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
      localWorkspaceFromThreadId(destination.conversationId) ??
      localWorkspaceFromThreadId(args.conversationId ?? ""),
    providerDestinationId: destination.conversationId,
    refreshVisibility: args.visibility !== undefined,
    visibility: args.visibility ?? "direct",
    metadata: { platform: "local" },
  };
}

type DestinationRow = typeof juniorDestinations.$inferSelect;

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

export async function upsertDestination(
  db: JuniorDatabase,
  destination: DestinationUpsert | undefined,
  nowMs: number,
  stored?: DestinationRow | null,
): Promise<{ id: string; visibility: ThreadPrivacy | null } | undefined> {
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

export function destinationVisibility(
  visibility: JuniorDestinationVisibility | undefined,
): ThreadPrivacy | null {
  if (visibility === undefined || visibility === "unknown") return null;
  return visibility === "public" ? "public" : "private";
}
