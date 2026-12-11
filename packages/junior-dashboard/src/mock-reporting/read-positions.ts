import type {
  ThreadDetailReport,
  ThreadReadPosition,
} from "@sentry/junior/api/schema";
import { readMockThreadDetail } from "./fixtures";

/** Process-local read positions so mock QA can reopen at unread rows. */
const mockReadPositions = new Map<string, number>();

/** Clear mock read positions so tests sharing a worker do not leak state. */
export function resetMockReadPositions(): void {
  mockReadPositions.clear();
}

/** Move a mock read position forward, like the API. */
export function markMockThreadRead(
  conversationId: string,
  lastReadSeq: number,
): ThreadReadPosition | undefined {
  const detail = readMockThreadDetail(conversationId);
  if (!detail) return undefined;
  const lastSeq = detail.events.at(-1)?.seq ?? 0;
  const stored = Math.max(
    mockReadPositions.get(conversationId) ?? -1,
    Math.min(lastReadSeq, lastSeq),
  );
  mockReadPositions.set(conversationId, stored);
  return { lastReadSeq: stored };
}

/** Add the mock read position to a detail report. */
export function withMockReadPosition(
  report: ThreadDetailReport,
): ThreadDetailReport {
  const lastReadSeq = mockReadPositions.get(report.conversationId);
  return lastReadSeq === undefined
    ? report
    : { ...report, readPosition: { lastReadSeq } };
}
