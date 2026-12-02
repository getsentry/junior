import { sql, type AnyColumn, type SQL } from "drizzle-orm";
import { isTopLevel } from "@/chat/conversations/kind-behavior";
import type { Conversation } from "@/chat/conversations/store";
import { juniorConversations, juniorDestinations } from "@/db/schema";

// A local Destination is final. A Conversation moves there when it moves into
// a Space or is published, and a write that still names its old place, such
// as Slack input or a Run that started there, keeps the local one.

/**
 * Return whether a write keeps the stored Destination, whatever Destination
 * it names. A child stores its parent's. A local one is final.
 */
export function keepsStoredDestination(
  existing: Conversation | undefined,
): boolean {
  return (
    existing !== undefined &&
    (!isTopLevel(existing) || existing.destination?.platform === "local")
  );
}

/** A local Destination has no Location, so it takes no channel name. */
export function channelNameFor(
  existing: Conversation | undefined,
  channelName: string | undefined,
): string | undefined {
  return existing?.destination?.platform === "local" ? undefined : channelName;
}

/**
 * SQL for an upsert: keep the stored column when the stored Destination is
 * local, else `next`. It holds even for a write that read the row before
 * the move committed.
 */
export function keepWhenStoredLocal(next: SQL, stored: AnyColumn): SQL {
  return sql`case when exists (select 1 from ${juniorDestinations} where ${juniorDestinations.id} = ${juniorConversations.destinationId} and ${juniorDestinations.provider} = 'local') then ${stored} else ${next} end`;
}
