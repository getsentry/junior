import type {
  CodeChangeStack,
  CodeChangeSummaryReport,
} from "@sentry/junior/api/schema";
import { ArrowUpRight } from "lucide-react";
import { type ReactNode, useEffect } from "react";
import { Link } from "react-router";

import { useActorOpenCodeChanges, useDashboardCoreData } from "../api";
import { ListedChangeSize } from "../components/ChangeSize";
import { SidebarAnnotationIcon } from "../threads/ThreadMeta";
import { IdleText, lastActivity } from "../threads/codeChangeIdle";
import { threadPath } from "../threads/threadRoutes";
import {
  type ListedObject,
  useListedObjects,
} from "../display-text/DisplayText";
import { automationPath } from "../format";
import { listedDraft } from "../listedCodeChange";
import { cn } from "../styles";
import { INBOX_STACK_CLASS, inboxCardClass } from "./inboxRowStyles";
import type { InboxFeedPages } from "./inboxData";
import type { InboxBundle } from "./inboxItemFormat";
import { fadeOverflowClass, fadeWhenOverflowing } from "../textFade";

export type PullRequestChangeRow = {
  change: CodeChangeSummaryReport;
  items: InboxBundle[];
  listed: ListedObject;
};

export type PullRequestSection = {
  changes: PullRequestChangeRow[];
  collapsedByDefault?: boolean;
  items: InboxBundle[];
  key: string;
  label: string;
};

const sameUrl = (url: string) => url.replace(/\/+$/, "").toLowerCase();

const waitedSince = (row: PullRequestChangeRow) =>
  Math.min(
    ...row.items
      .filter((item) => item.needsYou)
      .map((item) => Date.parse(item.waitingSince)),
  );

const byActivity = (a: PullRequestChangeRow, b: PullRequestChangeRow) =>
  lastActivity(b.change).localeCompare(lastActivity(a.change));

export function pullRequestSections(
  changes: readonly CodeChangeSummaryReport[],
  itemRows: readonly InboxBundle[],
  listedOf: (url: string | undefined) => ListedObject,
): PullRequestSection[] {
  const rows = changes
    .filter((change) => change.state === "open")
    .map((change): PullRequestChangeRow => ({
      change,
      listed: listedOf(change.url),
      items: change.url
        ? itemRows.filter(
            (row) =>
              row.newest.subject?.url &&
              sameUrl(row.newest.subject.url) === sameUrl(change.url!),
          )
        : [],
    }));
  const attached = new Set(rows.flatMap((row) => row.items));
  const loose = itemRows.filter((row) => !attached.has(row));
  const waiting = rows
    .filter((row) => row.items.some((item) => item.needsYou))
    .sort((a, b) => waitedSince(a) - waitedSince(b));
  const rest = rows.filter((row) => !waiting.includes(row));
  const drafts = rest.filter((row) => listedDraft(row.listed)).sort(byActivity);
  const others = rest
    .filter((row) => !listedDraft(row.listed))
    .sort(byActivity);
  return [
    {
      changes: waiting,
      items: loose.filter((row) => row.needsYou),
      key: "pr-waiting",
      label: "Waiting on you",
    },
    {
      changes: others,
      items: loose.filter((row) => !row.needsYou),
      key: "pr-others",
      label: "Waiting on others",
    },
    {
      changes: drafts,
      collapsedByDefault: true,
      items: [],
      key: "pr-drafts",
      label: "Drafts",
    },
  ].filter((section) => section.changes.length + section.items.length > 0);
}

type PullRequestEntry =
  | { kind: "change"; row: PullRequestChangeRow }
  | {
      kind: "stack";
      key: string;
      rows: PullRequestChangeRow[];
      stack: CodeChangeStack;
    };

const stackKey = (stack: CodeChangeStack) => `${stack.kind}:${stack.id}`;

export function stackedChanges(
  rows: readonly PullRequestChangeRow[],
): PullRequestEntry[] {
  const bySource = new Map<string, PullRequestChangeRow[]>();
  for (const row of rows) {
    const { stack } = row.change;
    if (!stack) continue;
    bySource.set(stackKey(stack), [
      ...(bySource.get(stackKey(stack)) ?? []),
      row,
    ]);
  }
  const placed = new Set<string>();
  return rows.flatMap((row): PullRequestEntry[] => {
    const { stack } = row.change;
    const siblings = stack ? bySource.get(stackKey(stack)) : undefined;
    if (!stack || !siblings || siblings.length < 2) {
      return [{ kind: "change", row }];
    }
    const key = stackKey(stack);
    if (placed.has(key)) return [];
    placed.add(key);
    return [{ key, kind: "stack", rows: siblings, stack }];
  });
}

export function usePullRequestSections(
  itemRows: readonly InboxBundle[],
  asks: InboxFeedPages,
  enabled: boolean,
) {
  const email = useDashboardCoreData().data?.me.user.email;
  const code = useActorOpenCodeChanges(enabled ? email : undefined);
  const { fetchNextPage, hasNextPage, isFetchNextPageError, isFetching } = code;
  useEffect(() => {
    if (enabled && hasNextPage && !isFetching && !isFetchNextPageError) {
      void fetchNextPage();
    }
  }, [enabled, fetchNextPage, hasNextPage, isFetchNextPageError, isFetching]);
  const asksLeft = enabled && asks.hasMore && !asks.loadingMore && !asks.failed;
  useEffect(() => {
    if (asksLeft) asks.loadMore();
  }, [asks, asksLeft]);
  const pages = code.data?.pages ?? [];
  const changes = pages.flatMap((page) => page.changes);
  const listedOf = useListedObjects(
    changes.flatMap((change) => (change.state === "open" ? change.url : [])),
  );
  const nowMs = pages[0] ? Date.parse(pages[0].generatedAt) : Date.now();
  return {
    error: code.isError && !pages[0],
    loading: enabled && Boolean(email) && code.isPending,
    nowMs,
    report: pages[0],
    sections: pullRequestSections(changes, itemRows, listedOf),
  };
}

export function PullRequestChange(props: {
  children?: ReactNode;
  expanded: boolean;
  nowMs: number;
  row: PullRequestChangeRow;
}) {
  const { change } = props.row;
  const title = change.title ?? `${change.repository} #${change.number}`;
  return (
    <li
      aria-label={title}
      className="grid list-none gap-1.5"
      data-dock-key={`change:${change.repository}#${change.number}`}
      data-expanded={props.expanded || undefined}
    >
      <div
        className={cn(
          inboxCardClass(false),
          "flex min-w-0 items-center justify-between gap-4 px-4 py-2.5 font-sans",
        )}
      >
        <div className="grid min-w-0 gap-0.5">
          <div className="flex min-w-0 items-center gap-2.5 font-display text-base font-medium text-dashboard-text">
            <SidebarAnnotationIcon
              decorative
              icon="git-pull-request"
              size={14}
            />
            {change.url ? (
              <a
                className="inline-flex min-w-0 items-center gap-1.5 text-inherit no-underline hover:underline"
                href={change.url}
                rel="noreferrer"
                target="_blank"
              >
                <span className={fadeOverflowClass} ref={fadeWhenOverflowing}>
                  {title}
                </span>
                <ArrowUpRight
                  aria-hidden="true"
                  className="shrink-0"
                  size={14}
                />
              </a>
            ) : (
              <span className={fadeOverflowClass} ref={fadeWhenOverflowing}>
                {title}
              </span>
            )}
          </div>
          <ListedChangeSize
            className="pl-6 text-xs text-dashboard-text-muted sm:hidden"
            listed={props.row.listed}
          />
        </div>
        <div className="flex shrink-0 items-center gap-4 text-xs text-dashboard-text-muted">
          <ListedChangeSize
            className="hidden sm:inline-block"
            listed={props.row.listed}
          />
          <span className="hidden sm:inline">
            {change.repository}{" "}
            <span className="tabular-nums">#{change.number}</span>
          </span>
          <span className="w-10 text-right tabular-nums">
            <IdleText change={change} nowMs={props.nowMs} />
          </span>
        </div>
      </div>
      {props.children ? (
        <ul className="m-0 grid gap-2 p-0 pl-6" data-dock-list="">
          {props.children}
        </ul>
      ) : null}
    </li>
  );
}

export function PullRequestStack(props: {
  children: ReactNode;
  count: number;
  stack: CodeChangeStack;
}) {
  const { stack } = props;
  const title = stack.title ?? "Untitled";
  return (
    <li aria-label={title} className={INBOX_STACK_CLASS}>
      <div className="flex min-h-7 min-w-0 items-center gap-2 pr-1 pl-2.5">
        <Link
          className="mr-auto flex min-w-0 rounded-sm text-sm font-medium text-dashboard-text-muted no-underline hover:text-dashboard-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-dashboard-focus"
          to={
            stack.kind === "automation"
              ? automationPath(stack.id)
              : threadPath(stack.id)
          }
        >
          <span className={fadeOverflowClass} ref={fadeWhenOverflowing}>
            {title}
          </span>
        </Link>
        <span className="px-1 text-xs text-dashboard-text-muted tabular-nums">
          {props.count}
          <span className="sr-only"> pull requests</span>
        </span>
      </div>
      <ul className="m-0 grid gap-1.5 p-0" data-dock-list="">
        {props.children}
      </ul>
    </li>
  );
}
