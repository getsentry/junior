import { EventsError } from "@modelcontextprotocol/server/ext/events";
import { logException } from "@/chat/logging";

export async function reportedEventCheck<T>(
  run: () => Promise<T>,
  attributes: Record<string, unknown> = {},
): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (!(error instanceof EventsError)) {
      logException(error, "mcp.events.check.failed", attributes);
    }
    throw error;
  }
}
