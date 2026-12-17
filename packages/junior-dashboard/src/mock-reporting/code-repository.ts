import type {
  CodeRepositoryReport,
  ThreadFeed,
} from "@sentry/junior/api/schema";

import type { CodeChangeState } from "@sentry/junior-plugin-api";

import { mockIdleCount, readMockCodeOverview } from "./fixtures";

const MOCK_WORKSPACES: Record<string, CodeRepositoryReport["workspaces"]> = {
  "getsentry/junior": [{ id: "workspace-junior", name: "junior" }],
};

export function readMockCodeRepository(
  repositoryId: string,
  state?: CodeChangeState,
): CodeRepositoryReport | undefined {
  const overview = readMockCodeOverview();
  const repository = overview.repositories.find(
    (entry) => entry.id === repositoryId,
  );
  if (!repository) return undefined;
  const changes = overview.changes.filter(
    (change) => change.repository === repository.name,
  );
  const countOf = (state: string) =>
    changes.filter((change) => change.state === state).length;
  return {
    activityDays: overview.activityDays,
    changeCounts: {
      closed: countOf("closed"),
      merged: countOf("merged"),
      open: countOf("open"),
    },
    changes: state
      ? changes.filter((change) => change.state === state)
      : changes,
    generatedAt: overview.generatedAt,
    repository: {
      id: repository.id,
      name: repository.name,
      provider: repository.provider,
      ...(repository.url ? { url: repository.url } : undefined),
    },
    summary: {
      closed: repository.closed,
      created: repository.created,
      idle: mockIdleCount(changes),
      merged: repository.merged,
      open: repository.open,
      ...(repository.mergeRate === undefined
        ? undefined
        : { mergeRate: repository.mergeRate }),
      ...(repository.medianCostUsd === undefined
        ? undefined
        : {
            costUsd: repository.medianCostUsd * repository.created,
            medianCostUsd: repository.medianCostUsd,
          }),
      ...(overview.summary.medianMergeTimeMs === undefined
        ? undefined
        : { medianMergeTimeMs: overview.summary.medianMergeTimeMs }),
    },
    windowEnd: overview.windowEnd,
    windowStart: overview.windowStart,
    workspaces: MOCK_WORKSPACES[repository.name] ?? [],
  };
}

export function filterMockThreadsByRepository(
  feed: ThreadFeed,
  repositoryId: string,
): ThreadFeed {
  const name = readMockCodeRepository(repositoryId)?.repository.name;
  return {
    ...feed,
    threads: name
      ? feed.threads.filter((conversation) =>
          conversation.sidebarAnnotations?.some((annotation) =>
            annotation.key.startsWith(`${name}#`),
          ),
        )
      : [],
  };
}
