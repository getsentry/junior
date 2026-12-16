import type { AppContext } from "@/app/context";
import {
  getEventAutomation,
  type StoredEventAutomation,
} from "@/automations/events/store";

export async function readEventAutomation(
  app: AppContext,
  id: string,
): Promise<StoredEventAutomation | undefined> {
  return await getEventAutomation(app.sql.db(), id);
}
