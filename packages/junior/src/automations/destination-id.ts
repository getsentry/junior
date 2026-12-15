import type { JuniorDatabase } from "@/db/db";
import {
  destinationUpsertFromDestination,
  upsertDestination,
} from "@/threads/sql/destination-upsert";
import type { AutomationDestination } from "./creator";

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
