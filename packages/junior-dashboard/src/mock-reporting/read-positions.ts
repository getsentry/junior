import type {
  ThreadDetailReport,
  ThreadReadPosition,
} from "@sentry/junior/api/schema";
import { readMockThreadDetail } from "./fixtures";

const mockReadPositions = new Map<string, number>();

export function resetMockReadPositions(): void {
  mockReadPositions.clear();
}

export function markMockThreadRead(
  threadId: string,
  lastReadSeq: number,
): ThreadReadPosition | undefined {
  const detail = readMockThreadDetail(threadId);
  if (!detail) return undefined;
  const lastSeq = detail.events.at(-1)?.seq ?? 0;
  const stored = Math.max(
    mockReadPositions.get(threadId) ?? -1,
    Math.min(lastReadSeq, lastSeq),
  );
  mockReadPositions.set(threadId, stored);
  return { lastReadSeq: stored };
}

export function withMockReadPosition(
  report: ThreadDetailReport,
): ThreadDetailReport {
  const lastReadSeq = mockReadPositions.get(report.threadId);
  return lastReadSeq === undefined
    ? report
    : { ...report, readPosition: { lastReadSeq } };
}
