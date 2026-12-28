import {
  EventsError,
  type CheckContext,
} from "@modelcontextprotocol/server/ext/events";
import { logException } from "@/chat/logging";

const MAX_EVENTS_PER_CHECK = 50;

export const POLL_ONLY = { push: false } as const;

export function eventLimit(ctx: CheckContext): number {
  return Math.min(ctx.maxEvents ?? MAX_EVENTS_PER_CHECK, MAX_EVENTS_PER_CHECK);
}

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
