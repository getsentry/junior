import type { ThreadReportEvent } from "@sentry/junior/api/schema";

import type { ThreadTranscript } from "../src/client/types";

export function thread(events: ThreadReportEvent[]): ThreadTranscript {
  return {
    kind: "thread",
    threadId: "conversation-1",
    cumulativeDurationMs: 0,
    displayTitle: "Thread",
    eventHistory: { status: "available" },
    events,
    generatedAt: "2026-01-01T00:01:00.000Z",
    isParticipant: false,
    lastProgressAt: "2026-01-01T00:00:00.000Z",
    lastSeenAt: "2026-01-01T00:00:00.000Z",
    startedAt: "2026-01-01T00:00:00.000Z",
    status: "done",
    turnActive: false,
    surface: "internal",
  };
}
