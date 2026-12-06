/**
 * Stored Automations, read through the runtime's store. Tests check what an
 * edit saved this way, so a `codemode` call, whose input the results do not
 * show, counts too.
 */
import type { AppContext } from "@/app/context";
import {
  getEventAutomation,
  type StoredEventAutomation,
} from "@/chat/event-automations/store";

/** Read one event automation by id. A deleted one has the `deleted` status. */
export async function readEventAutomation(
  app: AppContext,
  id: string,
): Promise<StoredEventAutomation | undefined> {
  return await getEventAutomation(app.sql.db(), id);
}
