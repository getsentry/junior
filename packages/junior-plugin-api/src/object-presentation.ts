import * as z from "zod";

/** Native object types. `task` is the stored name for a Ticket. */
export const objectTypeSchema = z.enum([
  "task",
  "code_change",
  "automation",
  "deployment",
  "calendar_event",
  "conversation",
  "person",
  "document",
  "message",
  "web_page",
  "chart",
  "event",
  "trace",
  "release",
  "dashboard",
  "monitor",
  "alert",
  "item",
]);
export type ObjectType = z.output<typeof objectTypeSchema>;

const objectTypeLabels = {
  task: "Ticket",
  code_change: "Code change",
  automation: "Automation",
  deployment: "Deployment",
  calendar_event: "Calendar event",
  conversation: "Conversation",
  person: "Person",
  document: "Document",
  message: "Message",
  web_page: "Web page",
  chart: "Chart",
  event: "Event",
  trace: "Trace",
  release: "Release",
  dashboard: "Dashboard",
  monitor: "Monitor",
  alert: "Alert",
  item: "Item",
} satisfies Record<ObjectType, string>;

const objectIconNames = [
  "issue-opened",
  "issue-closed",
  "git-pull-request",
  "git-pull-request-draft",
  "git-pull-request-closed",
  "git-merge",
  "git-merge-queue",
  "workflow",
  "rocket",
  "calendar",
  "comment-discussion",
  "person",
  "file",
  "comment",
  "globe",
  "graph",
  "pulse",
  "bell",
  "rows",
  "tag",
  "package",
  "apps",
] as const;
export type ObjectIconName = (typeof objectIconNames)[number];
export type ObjectTone =
  | "neutral"
  | "success"
  | "danger"
  | "warning"
  | "info"
  | "accent";

/** Resolve identity and state without replacing the type icon with a warning. */
export function objectPresentation(object: {
  objectType: ObjectType;
  status?: string | undefined;
  facts?: { type: string; state?: string; enabled?: boolean } | undefined;
}): { icon: ObjectIconName; tone: ObjectTone; label: string } {
  // Saved deployment cards used Item before Deployment became a native type.
  const type =
    object.objectType === "item" && object.facts?.type === "deployment"
      ? "deployment"
      : object.objectType;
  const status = object.status?.toLowerCase();
  let icon: ObjectIconName = (
    {
      task: "issue-opened",
      code_change: "git-pull-request",
      automation: "workflow",
      deployment: "rocket",
      calendar_event: "calendar",
      conversation: "comment-discussion",
      person: "person",
      document: "file",
      message: "comment",
      web_page: "globe",
      chart: "graph",
      event: "pulse",
      trace: "rows",
      release: "tag",
      dashboard: "apps",
      monitor: "bell",
      alert: "bell",
      item: "package",
    } satisfies Record<ObjectType, ObjectIconName>
  )[type];
  let tone: ObjectTone = type === "automation" ? "info" : "neutral";
  if (type === "code_change") {
    if (status === "draft") icon = "git-pull-request-draft";
    // GitHub shows a pull request in the merge queue in its attention
    // (amber) color.
    if (status === "queued") {
      icon = "git-merge-queue";
      tone = "warning";
    }
    if (status === "closed") {
      icon = "git-pull-request-closed";
      tone = "danger";
    }
    if (status === "merged") {
      icon = "git-merge";
      tone = "accent";
    }
    if (status === "open") tone = "success";
  } else if (type === "task") {
    if (status === "closed") {
      icon = "issue-closed";
      tone = "accent";
    }
    if (status === "open") tone = "success";
  } else if (type === "deployment") {
    if (status === "ready" || status === "succeeded") tone = "success";
    if (status === "error" || status === "failed") tone = "danger";
    if (status === "building" || status === "in_progress") tone = "info";
  } else if (type === "monitor") {
    // The provider's status names the state, such as "Down" or "Missed".
    // The tone follows the shared state, not that word.
    const state = object.facts?.state;
    if (state === "ok") tone = "success";
    if (state === "failing") tone = "danger";
    if (state === "pending") tone = "info";
  } else if (type === "alert") {
    if (object.facts?.enabled) tone = "success";
  } else if (type === "conversation") {
    if (status === "running") tone = "info";
    if (status === "failed") tone = "danger";
  }
  if (status === "warning" || status === "blocked") tone = "warning";
  return { icon, tone, label: objectTypeLabels[type] };
}

/** Public, versioned asset path shared by Slack delivery and the web host. */
export function objectIconPath(icon: ObjectIconName): string {
  return `/_junior/dashboard/object-icons/v1/${icon}.png`;
}
