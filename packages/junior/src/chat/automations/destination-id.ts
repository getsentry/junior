import type { JuniorDatabase } from "@/db/db";
import {
  destinationUpsertFromDestination,
  upsertDestination,
} from "@/chat/conversations/sql/destination-upsert";
import type { AutomationDestination } from "./creator";

/**
 * Return the id of the Destination row of an Automation's channel. Adds the
 * row with an unknown visibility when the channel has none, and never
 * changes a stored visibility.
 */
export async function automationDestinationId(
  db: JuniorDatabase,
  destination: AutomationDestination,
): Promise<string> {
  const row = await upsertDestination(
    db,
    destinationUpsertFromDestination({ destination }),
    Date.now(),
  );
  return row!.id;
}
