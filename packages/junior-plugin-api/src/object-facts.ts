import * as z from "zod";

const text = z.string().trim().min(1).max(160);
const count = z.number().int().nonnegative();

export const codeChangeSizeSchema = z.strictObject({
  changedFiles: count.optional(),
  additions: count.optional(),
  deletions: count.optional(),
});
export type CodeChangeSize = z.output<typeof codeChangeSizeSchema>;

const duration = z.number().finite().nonnegative();

const imagePath = z
  .string()
  .max(4000)
  .regex(/^\/api\/images\/[\w-]+\.[\w-]+\?w=\d+(&v=[\w-]+)?$/);

export const OBJECT_SUMMARY_MAX_LENGTH = 280;

const summary = z.string().trim().min(1).max(OBJECT_SUMMARY_MAX_LENGTH);

const trend = z.strictObject({
  label: text,
  points: z.array(z.number().finite().nonnegative()).min(2).max(60),
});

export const objectFactsSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("code_change"),
    summary: summary.optional(),
    author: text.optional(),
    sourceBranch: text.optional(),
    targetBranch: text.optional(),
    reviewers: z.array(text).max(5).optional(),
    approvers: z.array(text).max(5).optional(),
    assignees: z.array(text).max(5).optional(),
    review: z.enum(["required", "approved", "changes_requested"]).optional(),
    checks: z
      .union([
        z.strictObject({ passed: count, failed: count, pending: count }),
        z.literal("pending"),
      ])
      .optional(),
    mergeable: z.union([z.boolean(), z.literal("pending")]).optional(),
    titleParts: z
      .strictObject({
        breaking: z.boolean().optional(),
        scope: text.optional(),
        text: z.string().trim().min(1).max(512),
        type: text.optional(),
      })
      .optional(),
    changedFiles: count.optional(),
    additions: count.optional(),
    deletions: count.optional(),
    previewImageUrls: z
      .array(z.url({ protocol: /^https?$/ }).max(512))
      .min(1)
      .optional(),
  }),
  z.strictObject({
    type: z.literal("task"),
    summary: summary.optional(),
    assignees: z.array(text).max(5).optional(),
    priority: text.optional(),
    project: text.optional(),
    cycle: text.optional(),
    dueDate: z.iso.date().optional(),
    labels: z.array(text).max(5).optional(),
    trend: trend.optional(),
  }),
  z.strictObject({
    type: z.literal("deployment"),
    summary: summary.optional(),
    project: text.optional(),
    environment: text.optional(),
    revision: text.optional(),
    branch: text.optional(),
  }),
  z.strictObject({
    type: z.literal("calendar_event"),
    summary: summary.optional(),
    when: text.optional(),
    attendees: z.array(text).max(5).optional(),
  }),
  z.strictObject({
    type: z.literal("conversation"),
    summary: summary.optional(),
    participants: z.array(text).max(5).optional(),
    lastActivityAt: z.iso.datetime({ offset: true }).optional(),
  }),
  z.strictObject({
    type: z.literal("document"),
    summary: summary.optional(),
    owner: text.optional(),
    modifiedAt: z.iso.datetime({ offset: true }).optional(),
    thumbnailUrl: imagePath.optional(),
  }),
  z.strictObject({
    type: z.literal("message"),
    summary: summary.optional(),
    channel: text.optional(),
    author: text.optional(),
    sentAt: z.iso.datetime({ offset: true }).optional(),
  }),
  z.strictObject({
    type: z.literal("web_page"),
    summary: summary.optional(),
    siteName: text.optional(),
    author: text.optional(),
    media: z.enum(["video", "image"]).optional(),
    thumbnailUrl: imagePath.optional(),
  }),
  z.strictObject({
    type: z.literal("chart"),
    summary: summary.optional(),
    display: z.enum(["line", "bar", "area"]),
    yAxis: text,
    range: text,
    series: z
      .array(
        z.strictObject({
          label: text,
          points: z.array(z.number().finite()).min(2).max(120),
        }),
      )
      .min(1)
      .max(5),
  }),
  z.strictObject({
    type: z.literal("event"),
    summary: summary.optional(),
    level: text.optional(),
    project: text.optional(),
    release: text.optional(),
    environment: text.optional(),
    occurredAt: z.iso.datetime({ offset: true }).optional(),
  }),
  z.strictObject({
    type: z.literal("release"),
    summary: summary.optional(),
    version: text,
    projects: z.array(text).max(5),
    newIssues: count.optional(),
    crashFreeSessions: z.number().finite().min(0).max(100).optional(),
    deployCount: count.optional(),
    lastDeploy: z
      .strictObject({
        environment: text,
        finishedAt: z.iso.datetime({ offset: true }).optional(),
      })
      .optional(),
    releasedAt: z.iso.datetime({ offset: true }).optional(),
  }),
  z.strictObject({
    type: z.literal("monitor"),
    summary: summary.optional(),
    kind: z.enum(["metric", "cron", "uptime"]),
    state: z.enum(["ok", "failing", "pending", "paused"]),
    project: text.optional(),
    environment: text.optional(),
    detail: text.optional(),
    lastCheckedAt: z.iso.datetime({ offset: true }).optional(),
    trend: trend.optional(),
  }),
  z.strictObject({
    type: z.literal("alert"),
    summary: summary.optional(),
    enabled: z.boolean(),
    projects: z.array(text).max(5),
    trigger: text.optional(),
    notifies: z.array(text).max(5),
    lastTriggeredAt: z.iso.datetime({ offset: true }).optional(),
  }),
  z.strictObject({
    type: z.literal("trace"),
    summary: summary.optional(),
    rootOp: text.optional(),
    rootName: text.optional(),
    durationMs: duration,
    spanCount: count,
    errorCount: count,
    performanceIssueCount: count,
    projects: z.array(text).max(5),
    spans: z
      .array(
        z.strictObject({
          op: text.optional(),
          name: text,
          startMs: duration,
          durationMs: duration,
          issue: z.boolean().optional(),
        }),
      )
      .max(12),
  }),
  z.strictObject({
    type: z.literal("dashboard"),
    summary: summary.optional(),
    widgetCount: count,
    projects: z.array(text).max(5),
    environments: z.array(text).max(5),
    range: text,
    widgets: z.array(z.strictObject({ title: text, display: text })).max(8),
    charts: z
      .array(
        z.strictObject({
          title: text,
          display: z.enum(["line", "bar", "area"]),
          series: z
            .array(
              z.strictObject({
                label: text,
                points: z.array(z.number().finite()).min(2).max(60),
              }),
            )
            .min(1)
            .max(3),
        }),
      )
      .max(3),
  }),
  z.strictObject({
    type: z.literal("person"),
    summary: summary.optional(),
    email: text.optional(),
    slackHandle: text.optional(),
    githubHandle: z
      .string()
      .regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/)
      .optional(),
    avatarUrl: z
      .string()
      .max(500)
      .regex(/^\/api\/people\/avatars\/[^/?#]+(\?v=[\w-]+)?$/)
      .optional(),
  }),
]);
export type ObjectFacts = z.output<typeof objectFactsSchema>;

export function objectSummary(text: string): string | undefined {
  const words = text.split(/\s+/).filter(Boolean);
  const joined = words.join(" ");
  if (joined.length <= OBJECT_SUMMARY_MAX_LENGTH) return joined || undefined;
  let cut = "";
  for (const word of words) {
    const next = cut ? `${cut} ${word}` : word;
    if (next.length >= OBJECT_SUMMARY_MAX_LENGTH) break;
    cut = next;
  }
  if (!cut) {
    cut = joined.slice(0, OBJECT_SUMMARY_MAX_LENGTH - 1);
    if (/[\ud800-\udbff]$/.test(cut)) cut = cut.slice(0, -1);
  }
  return `${cut}…`;
}

function plural(value: number, noun: string): string {
  return `${value.toLocaleString("en-US")} ${noun}${value === 1 ? "" : "s"}`;
}

export function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${Number((ms / 1000).toPrecision(3))} s`;
  return `${Number((ms / 60_000).toPrecision(3))} min`;
}

type ObjectField = { href?: string; key: string; label: string; value: string };

const MONITOR_KINDS = {
  metric: "Metric alert",
  cron: "Cron job",
  uptime: "Uptime check",
} as const;
const MONITOR_DETAILS = {
  metric: "Alerts on",
  cron: "Schedule",
  uptime: "Checks",
} as const;

type FactField = [
  key: string,
  label: string,
  value: string | number | undefined,
  href?: string | undefined,
];
type FactsOf<T extends ObjectFacts["type"]> = Extract<ObjectFacts, { type: T }>;
type FactFieldReaders = {
  [T in ObjectFacts["type"]]: (facts: FactsOf<T>) => FactField[];
};

function list(values: string[] | undefined): string | undefined {
  return values?.length
    ? `${values.join(", ")}${values.length === 5 ? " (up to 5 shown)" : ""}`
    : undefined;
}

function codeChangeReviewers(
  facts: FactsOf<"code_change">,
): string | undefined {
  const approvers = facts.approvers ?? [];
  const waiting = (facts.reviewers ?? []).filter(
    (login) => !approvers.includes(login),
  );
  return (
    [...approvers.map((login) => `${login} (approved)`), ...waiting].join(
      ", ",
    ) || undefined
  );
}

function dateTime(value: string | undefined): string | undefined {
  return (
    value &&
    new Date(value).toLocaleString(undefined, {
      dateStyle: "medium",
      timeStyle: "short",
    })
  );
}

const FACT_FIELDS = {
  code_change: (facts) => [
    ["sourceBranch", "Branch", facts.sourceBranch],
    ["author", "Author", facts.author],
    ["reviewers", "Reviewers", codeChangeReviewers(facts)],
    ["assignees", "Assignees", list(facts.assignees)],
  ],
  task: (facts) => [
    [
      "assignees",
      "Assignees",
      facts.assignees?.length === 0 ? "Unassigned" : list(facts.assignees),
    ],
    ["priority", "Priority", facts.priority],
    ["project", "Project", facts.project],
    ["cycle", "Cycle", facts.cycle],
    ["dueDate", "Due", facts.dueDate],
    ["labels", "Labels", list(facts.labels)],
  ],
  deployment: (facts) => [
    ["environment", "Environment", facts.environment],
    ["project", "Project", facts.project],
    ["revision", "Revision", facts.revision],
    ["branch", "Branch", facts.branch],
  ],
  calendar_event: (facts) => [
    ["when", "When", facts.when],
    ["attendees", "Attendees", list(facts.attendees)],
  ],
  conversation: (facts) => [
    ["participants", "Participants", list(facts.participants)],
    ["lastActivityAt", "Last activity", dateTime(facts.lastActivityAt)],
  ],
  document: (facts) => [
    ["owner", "Owner", facts.owner],
    ["modifiedAt", "Modified", dateTime(facts.modifiedAt)],
  ],
  message: (facts) => [
    ["channel", "Channel", facts.channel],
    ["author", "Author", facts.author],
    ["sentAt", "Sent", dateTime(facts.sentAt)],
  ],
  web_page: (facts) => [
    ["siteName", "Site", facts.siteName],
    ["author", "Author", facts.author],
  ],
  chart: (facts) => [["range", "Range", facts.range]],
  event: (facts) => [
    ["level", "Level", facts.level],
    ["project", "Project", facts.project],
    ["release", "Release", facts.release],
    ["environment", "Environment", facts.environment],
  ],
  release: (facts) => [
    ["projects", "Projects", list(facts.projects)],
    ["newIssues", "New issues", facts.newIssues?.toLocaleString("en-US")],
    [
      "crashFreeSessions",
      "Crash-free sessions",
      facts.crashFreeSessions === undefined
        ? undefined
        : `${Number(facts.crashFreeSessions.toFixed(2))}%`,
    ],
    [
      "deploys",
      "Deploys",
      facts.deployCount === undefined
        ? undefined
        : facts.lastDeploy
          ? `${facts.deployCount.toLocaleString("en-US")}, last to ${facts.lastDeploy.environment}`
          : facts.deployCount.toLocaleString("en-US"),
    ],
  ],
  monitor: (facts) => [
    ["kind", "Kind", MONITOR_KINDS[facts.kind]],
    ["project", "Project", facts.project],
    ["environment", "Environment", facts.environment],
    ["detail", MONITOR_DETAILS[facts.kind], facts.detail],
  ],
  alert: (facts) => [
    [
      "projects",
      facts.projects.length === 1 ? "Project" : "Projects",
      list(facts.projects),
    ],
    ["trigger", "When", facts.trigger],
    ["notifies", "Notifies", list(facts.notifies)],
    ["lastTriggeredAt", "Last triggered", dateTime(facts.lastTriggeredAt)],
  ],
  trace: (facts) => [
    ["duration", "Duration", formatDuration(facts.durationMs)],
    ["spans", "Spans", facts.spanCount.toLocaleString("en-US")],
    [
      "issues",
      "Issues",
      `${plural(facts.errorCount, "error")}, ${plural(facts.performanceIssueCount, "performance issue")}`,
    ],
    ["projects", "Projects", list(facts.projects)],
  ],
  dashboard: (facts) => [
    ["widgets", "Widgets", facts.widgetCount.toLocaleString("en-US")],
    ["projects", "Projects", list(facts.projects)],
    ["environments", "Environments", list(facts.environments)],
    ["range", "Time range", facts.range],
  ],
  person: (facts) => [
    ["email", "Email", facts.email],
    ["slackHandle", "Slack", facts.slackHandle && `@${facts.slackHandle}`],
    [
      "githubHandle",
      "GitHub",
      facts.githubHandle && `@${facts.githubHandle}`,
      facts.githubHandle && `https://github.com/${facts.githubHandle}`,
    ],
  ],
} satisfies FactFieldReaders;

function factFields<T extends ObjectFacts["type"]>(
  facts: FactsOf<T>,
): FactField[] {
  const read: FactFieldReaders[T] = FACT_FIELDS[facts.type];
  return read(facts);
}

export function objectFactFields(
  facts: ObjectFacts | undefined,
): ObjectField[] {
  if (!facts) return [];
  return factFields(facts)
    .filter(([, , value]) => value !== undefined && value !== "")
    .map(([key, label, value, href]) => ({
      key,
      label,
      value: String(value),
      ...(href && { href }),
    }))
    .slice(0, 4);
}
