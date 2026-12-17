import { threadTurnIsActive } from "./turnActivity";
import { ObjectIcon } from "../components/ObjectIcon";
import { Badge } from "../components/ui/badge";
import {
  objectPresentation,
  type CodeChangeState,
} from "@sentry/junior-plugin-api";
import {
  CircleDashed,
  CircleDot,
  CircleX,
  GitMerge,
  GitPullRequest,
  LockKeyhole,
  TriangleAlert,
} from "lucide-react";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { ThreadDetailReport } from "@sentry/junior/api/schema";

import {
  formatThreadDuration,
  slackLocationLabel,
  summarizeCost,
  summarizeModelCost,
  summarizeModelUsage,
  summarizeUsage,
} from "../format";
import {
  Tooltip,
  TooltipContent,
  TooltipTitle,
  TooltipTrigger,
} from "../components/ui/tooltip";
import { cn } from "../styles";
import {
  CostMetric,
  DurationMetric,
  SubagentsMetric,
  TokenMetric,
} from "./TelemetryMetrics";
import type { Thread } from "../types";
import { objectSource } from "./objectSource";
import {
  projectSidebarAnnotationBadges,
  type SidebarAnnotation,
  type SidebarAnnotationBadgeGroup,
} from "./sidebarAnnotationBadges";
import { linkStatusLabel, type ThreadLink } from "./ThreadLinkedWork";
import { OutboundLink } from "../components/OutboundLink";
import { useMobileLayout } from "../layoutMedia";
import { formatRelativeTime, formatTime } from "../time";

export function PendingAuthorization(props: {
  authorization: {
    authorizationUrl: string;
    completionText: string;
    label: string;
  };
}) {
  return (
    <div className="mb-2 rounded-lg border border-dashboard-accent/20 bg-dashboard-accent/[0.07] px-3 py-2.5 font-sans text-sm text-dashboard-text">
      <OutboundLink
        className="font-medium text-dashboard-accent-text underline decoration-dashboard-accent/40 underline-offset-2 hover:text-dashboard-accent-text"
        href={props.authorization.authorizationUrl}
      >
        {props.authorization.label}
      </OutboundLink>
      <p className="mb-0 mt-1 text-xs text-dashboard-text-muted">
        {props.authorization.completionText}
      </p>
    </div>
  );
}

export function ThreadPrivacyChip(props: { visibility: Thread["visibility"] }) {
  if (props.visibility !== "private") return null;
  const label =
    "Private thread. Only members of this thread can see this transcript.";
  return (
    <span
      className="inline-flex items-center text-dashboard-text-muted"
      role="note"
      title={label}
    >
      <LockKeyhole aria-hidden="true" className="size-3.5 shrink-0" />
      <span className="sr-only">{label}</span>
    </span>
  );
}

export function ThreadSidebarAnnotations(props: {
  annotations: ThreadDetailReport["sidebarAnnotations"] | undefined;
}) {
  const { annotations } = props;
  const isMobile = useMobileLayout();
  const [side, setSide] = useState<"top" | "bottom">("top");
  if (!annotations?.length) return null;

  const details = annotations.map((annotation) =>
    sidebarAnnotationDetail(annotation),
  );
  const badges = projectSidebarAnnotationBadges(annotations);
  const useMobileFacepile = isMobile && badges.groups.length > 1;
  const mobileFacepileAnnotations = useMobileFacepile
    ? badges.groups.flatMap((group) => group.annotations)
    : [];

  return (
    <Tooltip
      onOpenChange={(open, details) => {
        if (open && details.trigger) setSide(sideWithMoreRoom(details.trigger));
      }}
    >
      <TooltipTrigger
        render={
          <span
            aria-label={`Linked work, newest first: ${details.join(", ")}`}
            className="pointer-events-auto inline-flex min-w-0 max-w-full items-center"
          >
            {useMobileFacepile ? (
              <SidebarAnnotationIconFacepile
                annotations={mobileFacepileAnnotations}
                cutoutColor="var(--color-dashboard-surface-panel)"
              />
            ) : (
              <span className="inline-flex min-w-0 items-center gap-1">
                {badges.labeledGroups.map((group) => (
                  <SidebarAnnotationGroupChip group={group} key={group.label} />
                ))}
                {badges.overflowGroupCount > 0 ? (
                  <Badge
                    className="inline-flex h-5 min-w-7 shrink-0 items-center justify-center"
                    variant="count"
                  >
                    +{badges.overflowGroupCount}
                  </Badge>
                ) : null}
              </span>
            )}
          </span>
        }
      />
      <TooltipContent align="start" side={side}>
        <TooltipTitle>Linked work</TooltipTitle>
        <ul className="thin-scrollbar m-0 max-h-80 list-none space-y-1 overflow-y-auto overscroll-contain p-0 pr-1">
          {annotations.map((annotation, index) => (
            <li
              className="flex min-w-0 items-center gap-1.5"
              key={`${annotation.key}:${index}`}
            >
              {annotation.objectType ? (
                <ObjectIcon
                  {...annotation}
                  objectType={annotation.objectType}
                  size={14}
                />
              ) : annotation.icon ? (
                <SidebarAnnotationIcon icon={annotation.icon} />
              ) : null}
              <span className="min-w-0 truncate">{details[index]}</span>
            </li>
          ))}
        </ul>
      </TooltipContent>
    </Tooltip>
  );
}

function SidebarAnnotationIconFacepile(props: {
  annotations: SidebarAnnotation[];
  cutoutColor: string;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "relative isolate inline-flex h-[18px] min-w-0 items-center",
        props.className,
      )}
    >
      <FittingIcons
        className="-m-0.5 h-[22px] min-w-[22px] p-0.5"
        icons={props.annotations.map((annotation, index) => (
          <SidebarAnnotationStatusChip
            annotation={annotation}
            cutoutColor={props.cutoutColor}
            key={annotation.key}
            stacked={index > 0}
            zIndex={index + 1}
          />
        ))}
        overflow={(count) => (
          <Badge
            aria-hidden="true"
            className="relative -ml-0.5 box-border inline-flex h-[18px] min-w-[18px] shrink-0 items-center justify-center px-1"
            style={{
              boxShadow: `0 0 0 2px ${props.cutoutColor}`,
              zIndex: props.annotations.length + 1,
            }}
            variant="count"
          >
            +{count}
          </Badge>
        )}
      />
    </span>
  );
}

export function FittingIcons(props: {
  className: string;
  icons: ReactNode[];
  overflow(count: number): ReactNode;
}) {
  const rowRef = useRef<HTMLSpanElement>(null);
  const overflowRef = useRef<HTMLSpanElement>(null);
  const total = props.icons.length;
  const [shown, setShown] = useState(total);

  useLayoutEffect(() => {
    const row = rowRef.current;
    if (!row) return;
    const items = () => Array.from(row.children);
    const countFirstLine = () => {
      const all = items();
      const bottom = all[0]?.getBoundingClientRect().bottom ?? 0;
      return all.filter((item) => item.getBoundingClientRect().top < bottom)
        .length;
    };
    const measure = () => {
      row.style.maxWidth = "";
      const overflow = overflowRef.current;
      if (overflow) overflow.style.display = "none";
      const fitting = countFirstLine();
      if (overflow) overflow.style.display = "";
      const next = fitting === total || !overflow ? fitting : countFirstLine();
      setShown(next);
      const last = items()[next - 1];
      if (next === total || !last) return;
      const end =
        last.getBoundingClientRect().right +
        parseFloat(getComputedStyle(row).paddingRight);
      row.style.maxWidth = `${Math.ceil(end - row.getBoundingClientRect().left)}px`;
    };
    measure();
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    });
    observer.observe(row);
    const container = row.parentElement?.parentElement;
    if (container) observer.observe(container);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [shown, total]);

  return (
    <>
      <span
        className={cn(
          "flex flex-wrap items-center gap-y-6 overflow-hidden",
          props.className,
        )}
        ref={rowRef}
      >
        {props.icons}
      </span>
      {shown < total ? (
        <span className="contents" ref={overflowRef}>
          {props.overflow(total - shown)}
        </span>
      ) : null}
    </>
  );
}

function SidebarAnnotationGroupChip(props: {
  group: SidebarAnnotationBadgeGroup;
}) {
  return (
    <Badge className="inline-flex h-5 items-center gap-1" variant="count">
      <FittingIcons
        className="h-3.5 min-w-3.5 gap-x-1"
        icons={props.group.annotations.flatMap((annotation) =>
          annotation.objectType ? (
            <ObjectIcon
              {...annotation}
              objectType={annotation.objectType}
              key={annotation.key}
              className="size-3.5"
              decorative
              size={14}
            />
          ) : annotation.icon ? (
            <SidebarAnnotationIcon
              decorative
              icon={annotation.icon}
              key={annotation.key}
              size={11}
            />
          ) : (
            []
          ),
        )}
        overflow={(count) => (
          <span className="shrink-0 tabular-nums">+{count}</span>
        )}
      />
      <span className="max-w-40 shrink-0 truncate whitespace-nowrap">
        {props.group.label}
      </span>
    </Badge>
  );
}

function SidebarAnnotationStatusChip(props: {
  annotation: SidebarAnnotation;
  cutoutColor: string;
  stacked?: boolean;
  zIndex: number;
}) {
  const tone = props.annotation.icon
    ? SIDEBAR_ICON_PRESENTATION[props.annotation.icon]
    : undefined;
  return (
    <span
      aria-hidden="true"
      className={cn(
        "relative box-border inline-flex size-[18px] shrink-0 items-center justify-center rounded-full border border-dashboard-border-strong bg-dashboard-control",
        props.stacked && "-ml-1",
      )}
      style={{
        boxShadow: `0 0 0 2px ${props.cutoutColor}`,
        zIndex: props.zIndex,
      }}
      title={tone?.label}
    >
      {props.annotation.objectType ? (
        <ObjectIcon
          {...props.annotation}
          objectType={props.annotation.objectType}
          decorative
          size={12}
        />
      ) : props.annotation.icon ? (
        <SidebarAnnotationIcon
          decorative
          icon={props.annotation.icon}
          size={11}
        />
      ) : (
        <span className="font-sans text-2xs font-semibold leading-none text-dashboard-text-muted">
          {props.annotation.label.slice(0, 1)}
        </span>
      )}
    </span>
  );
}

function sideWithMoreRoom(trigger: Element): "top" | "bottom" {
  const rect = trigger.getBoundingClientRect();
  return rect.top > window.innerHeight - rect.bottom ? "top" : "bottom";
}

function sidebarAnnotationDetail(annotation: {
  key: string;
  label: string;
  objectType?: SidebarAnnotation["objectType"] | undefined;
  status?: string | undefined;
}): string {
  const identity = annotation.objectType
    ? [
        objectPresentation({ objectType: annotation.objectType }).label,
        annotation.status,
      ]
        .filter(Boolean)
        .join(": ")
    : "";
  const label =
    annotation.key.includes("/") || annotation.key.includes("#")
      ? annotation.key
      : annotation.label;
  return [identity, label].filter(Boolean).join(" · ");
}

type SidebarAnnotationIconName = NonNullable<
  NonNullable<ThreadDetailReport["sidebarAnnotations"]>[number]["icon"]
>;

export const OPEN_TONE_CLASS = "text-[#3fb950] light:text-[#1a7f37]";
export const CLOSED_TONE_CLASS = "text-[#f85149] light:text-[#cf222e]";
export const ATTENTION_TONE_CLASS = "text-[#d29922] light:text-[#9a6700]";

const SIDEBAR_ICON_PRESENTATION = {
  "circle-dot": {
    className: OPEN_TONE_CLASS,
    Icon: CircleDot,
    label: "Open",
  },
  "circle-dashed": {
    className: "text-[#8c959f] light:text-[#59636e]",
    Icon: CircleDashed,
    label: "Draft",
  },
  "circle-x": {
    className: CLOSED_TONE_CLASS,
    Icon: CircleX,
    label: "Closed",
  },
  "git-merge": {
    className: "text-[#a371f7] light:text-[#8250df]",
    Icon: GitMerge,
    label: "Merged",
  },
  "git-pull-request": {
    className: OPEN_TONE_CLASS,
    Icon: GitPullRequest,
    label: "Open pull request",
  },
  "triangle-alert": {
    className: ATTENTION_TONE_CLASS,
    Icon: TriangleAlert,
    label: "Needs attention",
  },
} satisfies Record<
  SidebarAnnotationIconName,
  { className: string; Icon: typeof CircleDot; label: string }
>;

export function codeChangeTone(
  state: CodeChangeState,
  draft: boolean,
): { className: string; label: string } {
  return SIDEBAR_ICON_PRESENTATION[
    state === "merged"
      ? "git-merge"
      : state === "closed"
        ? "circle-x"
        : draft
          ? "circle-dashed"
          : "circle-dot"
  ];
}

export function SidebarAnnotationIcon(props: {
  icon: SidebarAnnotationIconName;
  size?: number;
  decorative?: boolean;
}) {
  const presentation = SIDEBAR_ICON_PRESENTATION[props.icon];
  const size = props.size ?? 11;
  return (
    <span
      aria-hidden={props.decorative ? true : undefined}
      className={cn(
        "inline-flex shrink-0 items-center justify-center leading-none",
        presentation.className,
      )}
      style={{ width: size, height: size }}
      title={props.decorative ? undefined : presentation.label}
    >
      <presentation.Icon
        aria-hidden="true"
        className="block"
        size={size}
        strokeWidth={2.25}
      />
      {props.decorative ? null : (
        <span className="sr-only">{presentation.label}</span>
      )}
    </span>
  );
}

export function ThreadAnnotations(props: { links: readonly ThreadLink[] }) {
  return (
    <div className="flex gap-x-4 gap-y-2 overflow-x-auto">
      {props.links.map((link) => (
        <OutboundLink
          className="inline-flex min-w-0 max-w-full shrink-0 items-center gap-2 rounded-md px-1 py-0.5 font-sans text-xs leading-snug text-dashboard-text no-underline transition-colors hover:text-dashboard-accent-text focus-visible:outline focus-visible:outline-2 focus-visible:outline-dashboard-focus"
          href={link.url}
          key={link.key}
          title={[
            link.label,
            objectSource(link.plugin),
            linkStatusLabel(link.status),
            link.description,
          ]
            .filter(Boolean)
            .join(" · ")}
        >
          <ObjectIcon
            facts={link.facts}
            objectType={link.objectType}
            size={16}
            status={link.status}
          />
          <span className="min-w-0 break-words">{link.label}</span>
        </OutboundLink>
      ))}
    </div>
  );
}

function LocationLink(props: {
  label: string;
  locationUrl?: string | undefined;
}) {
  return props.locationUrl ? (
    <OutboundLink
      className="hover:text-dashboard-text"
      href={props.locationUrl}
    >
      {props.label}
    </OutboundLink>
  ) : (
    props.label
  );
}

export function liveModelId(
  detail: ThreadDetailReport | undefined,
): string | undefined {
  if (!detail) return undefined;
  const openTurns = new Set<string>();
  let modelId: string | undefined;
  for (const event of detail.events) {
    const data = event.data;
    if (data.type === "turn_lifecycle") {
      if (data.state === "started") openTurns.add(data.turnId);
      else openTurns.delete(data.turnId);
      if (openTurns.size === 0) modelId = undefined;
      continue;
    }
    if (openTurns.size > 0 && event.model) modelId = event.model.modelId;
  }
  return openTurns.size > 0 ? modelId : undefined;
}

type ThreadStatsProps = {
  conversation: Thread | undefined;
  detail?: ThreadDetailReport | undefined;
  showUsageBreakdown?: boolean;
};

export function hasThreadStats(props: ThreadStatsProps): boolean {
  return threadStatItems(props).length > 0;
}

type ThreadStatItem = {
  content: ReactNode;
  key: string;
  label: string;
};

export function ThreadStats(props: ThreadStatsProps) {
  const stats = threadStatItems(props);
  if (stats.length === 0) return null;
  return (
    <dl className="m-0 grid min-w-0 gap-2 text-xs leading-snug">
      {stats.map((item) => (
        <div
          className="flex min-w-0 items-baseline justify-between gap-4"
          key={item.key}
        >
          <dt className="shrink-0 text-dashboard-text-muted">{item.label}</dt>
          <dd className="m-0 min-w-0 break-words text-right tabular-nums text-dashboard-text">
            {item.content}
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function threadLocation(
  conversation: Thread | undefined,
  detail: ThreadDetailReport | undefined,
): ReactNode {
  if (!conversation) return null;
  const location = slackLocationLabel(conversation, { includeId: false });
  if (!location) return null;
  return (
    <LocationLink
      label={location}
      locationUrl={detail?.locationUrl ?? conversation.locationUrl}
    />
  );
}

export function threadCost(
  conversation: Thread | undefined,
  detail: ThreadDetailReport | undefined,
  options?: {
    align?: "left" | "right";
    onClick?: (() => void) | undefined;
    placement?: "above" | "below";
  },
): ReactNode {
  if (!conversation) return null;
  const costSummary = summarizeCost(
    detail?.cumulativeUsage ?? conversation.cumulativeUsage,
  );
  const auxiliaryCosts = detail?.auxiliaryCosts ?? conversation.auxiliaryCosts;
  const live = threadTurnIsActive(detail, conversation);
  const modelUsage = detail?.modelUsage;
  const modelCost = summarizeModelCost(modelUsage);
  if (!costSummary && !modelCost && !auxiliaryCosts && !live) {
    return null;
  }
  return (
    <CostMetric
      align={options?.align}
      auxiliaryCosts={auxiliaryCosts}
      childAgentTotals={
        detail?.childAgentTotals ?? conversation.childAgentTotals
      }
      live={live}
      liveModelId={liveModelId(detail)}
      modelUsage={modelUsage}
      onClick={options?.onClick}
      summary={costSummary}
      tooltipPlacement={options?.placement}
    />
  );
}

function tokenMetric(props: {
  conversation: Thread;
  detail?: ThreadDetailReport | undefined;
}): ReactNode {
  const usage =
    props.detail?.cumulativeUsage ?? props.conversation.cumulativeUsage;
  const summary =
    summarizeModelUsage(props.detail?.modelUsage) ?? summarizeUsage(usage);
  if (!summary) return null;
  const completeDetail = props.detail?.previousCursor
    ? undefined
    : props.detail;
  return (
    <TokenMetric
      childAgentTotals={
        props.detail?.childAgentTotals ?? props.conversation.childAgentTotals
      }
      compactionCount={
        completeDetail
          ? completeDetail.events.filter(
              (event) => event.data.type === "compaction",
            ).length
          : undefined
      }
      live={threadTurnIsActive(props.detail, props.conversation)}
      liveModelId={liveModelId(props.detail)}
      modelUsage={props.detail?.modelUsage}
      summary={summary}
    />
  );
}

function durationMetric(
  conversation: Thread,
  detail: ThreadDetailReport | undefined,
): ReactNode {
  const label = formatThreadDuration(conversation);
  if (label === "none") return null;
  return (
    <DurationMetric
      childAgentTotals={
        detail?.childAgentTotals ?? conversation.childAgentTotals
      }
      durationMs={conversation.cumulativeDurationMs}
      endedAt={conversation.lastSeenAt}
      label={label}
      startedAt={conversation.startedAt}
    />
  );
}

function threadStatItems(props: ThreadStatsProps): ThreadStatItem[] {
  if (!props.conversation) return [];
  const childAgentTotals =
    props.detail?.childAgentTotals ?? props.conversation.childAgentTotals;
  const lastActivityAt = props.conversation.lastSeenAt;
  const duration = durationMetric(props.conversation, props.detail);
  const tokens = props.showUsageBreakdown
    ? null
    : tokenMetric({ conversation: props.conversation, detail: props.detail });
  const cost = props.showUsageBreakdown
    ? null
    : threadCost(props.conversation, props.detail);
  const startedAt = props.conversation.startedAt;
  const rawStats: Array<ThreadStatItem | undefined> = [
    startedAt
      ? {
          content: (
            <time dateTime={startedAt}>
              {formatTime(startedAt, {
                dateStyle: "medium",
                timeStyle: "short",
              })}
            </time>
          ),
          key: "started",
          label: "Started",
        }
      : undefined,
    lastActivityAt
      ? {
          content: (
            <time
              dateTime={lastActivityAt}
              title={formatTime(lastActivityAt, {
                dateStyle: "medium",
                timeStyle: "short",
              })}
            >
              {formatRelativeTime(lastActivityAt)}
            </time>
          ),
          key: "last-activity",
          label: "Last activity",
        }
      : undefined,
    duration
      ? {
          content: duration,
          key: "duration",
          label: "Runtime",
        }
      : undefined,
    tokens
      ? {
          content: tokens,
          key: "tokens",
          label: "Tokens",
        }
      : undefined,
    cost
      ? {
          content: cost,
          key: "cost",
          label: "Cost",
        }
      : undefined,
    childAgentTotals
      ? {
          content: <SubagentsMetric childAgentTotals={childAgentTotals} />,
          key: "subagents",
          label: "Child threads",
        }
      : undefined,
  ];
  return rawStats.filter((item): item is ThreadStatItem => item !== undefined);
}
