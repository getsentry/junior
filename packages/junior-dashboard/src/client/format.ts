import { threadTurnIsActive } from "./threads/turnActivity";
import type { BundledLanguage } from "shiki/bundle/web";
import type {
  ActorIdentity,
  ThreadAuxiliaryCosts,
  ThreadFeedItem,
  ThreadModelUsage,
  ThreadSummaryReport,
  ThreadUsage,
} from "@sentry/junior/api/schema";
import type {
  Thread,
  ThreadTranscript,
  TranscriptViewMessage,
  TranscriptViewPart,
} from "./types";
import { getDashboardAgentName } from "./agentName";
import { personFromActor, type Person } from "./person";
import { threadTranscriptMessages } from "./threads/eventTranscript";
import { formatRuntime } from "./time";

function parseTime(value: string | undefined): number | null {
  if (!value) return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? time : null;
}

export function formatPayloadSize(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  const serialized = typeof value === "string" ? value : JSON.stringify(value);
  if (serialized === undefined) return undefined;
  const bytes = new TextEncoder().encode(serialized).byteLength;
  if (bytes < 1_000) return `${bytes}b`;
  return `${Math.round(bytes / 1_000)}kb`;
}

function formatNumber(value: number | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "0";
  const number = Math.max(0, Math.floor(value));
  if (number < 1000) return String(number);

  const units: Array<[string, number]> = [
    ["t", 1_000_000_000_000],
    ["b", 1_000_000_000],
    ["m", 1_000_000],
    ["k", 1_000],
  ];
  const [suffix, divisor] =
    units.find(([, threshold]) => number >= threshold) ?? units[1]!;
  const scaled = number / divisor;
  const formatted =
    scaled >= 100 || Number.isInteger(scaled)
      ? Math.round(scaled).toString()
      : scaled >= 10
        ? Math.round(scaled).toString()
        : (Math.floor(scaled * 10) / 10).toFixed(1).replace(/\.0$/, "");
  return `${formatted}${suffix}`;
}

function getFiniteTokenCount(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(0, Math.floor(value))
    : undefined;
}

function getUsageComponentTotal(usage: ThreadUsage): number | undefined {
  return [
    usage.inputTokens,
    usage.outputTokens,
    usage.cachedInputTokens,
    usage.cacheCreationTokens,
  ].reduce<number | undefined>((sum, value) => {
    const count = getFiniteTokenCount(value);
    if (count === undefined) return sum;
    return (sum ?? 0) + count;
  }, undefined);
}

function transcriptSource(conversation: ThreadTranscript) {
  return threadTranscriptMessages(conversation);
}

export type TranscriptRoleKind =
  | "assistant"
  | "other"
  | "system"
  | "tool"
  | "user";

export function transcriptRoleKind(role: string): TranscriptRoleKind {
  const normalized = role.toLowerCase();
  if (normalized === "assistant") return "assistant";
  if (normalized === "user") return "user";
  if (normalized === "system") return "system";
  if (normalized.includes("tool")) return "tool";
  return "other";
}

function hasTextPart(
  message: Pick<TranscriptViewMessage, "parts" | "role">,
): boolean {
  return message.parts.some((part) => {
    if (part.type !== "text") return false;
    if (part.redacted) return true;
    return typeof part.text === "string" && part.text.trim().length > 0;
  });
}

function isThreadMessage(
  message: Pick<TranscriptViewMessage, "parts" | "role">,
): boolean {
  const kind = transcriptRoleKind(message.role);
  if (kind !== "user" && kind !== "assistant") return false;
  if (kind === "assistant") return hasTextPart(message);
  return message.parts.length > 0;
}

export function threadMessageCount(conversation: ThreadTranscript): number {
  return transcriptSource(conversation).filter(isThreadMessage).length;
}

export type ToolCallSummaryItem = {
  count: number;
  name: string;
};

export type ToolCallSummary = {
  items: ToolCallSummaryItem[];
  total: number;
};

export function summarizeToolCalls(
  conversation: ThreadTranscript,
  limit = 5,
): ToolCallSummary {
  const byName = new Map<string, ToolCallSummaryItem>();
  const seen = new Set<string>();
  let total = 0;

  for (const event of conversation.events) {
    if (event.data.type !== "tool_calls") continue;
    for (const call of event.data.calls) {
      if (seen.has(call.toolCallId)) continue;
      seen.add(call.toolCallId);
      const item = byName.get(call.name) ?? {
        count: 0,
        name: call.name,
      };
      item.count += 1;
      byName.set(call.name, item);
      total += 1;
    }
  }

  const items = [...byName.values()]
    .sort(
      (left, right) =>
        right.count - left.count || left.name.localeCompare(right.name),
    )
    .slice(0, limit);

  return { items, total };
}

export type MessageSummaryItem = {
  author: string;
  bytes: number;
};

export type MessageSummary = {
  items: MessageSummaryItem[];
  total: number;
};

export function transcriptMessageActor(
  conversation: ThreadTranscript,
  message: TranscriptViewMessage,
): ActorIdentity | undefined {
  if (transcriptRoleKind(message.role) !== "user") return undefined;
  if (message.fromParentAgent) return undefined;
  const author = message.actorIdentityId
    ? conversation.authors?.[message.actorIdentityId]
    : undefined;
  if (author) return author;
  if (actorLabel(message.actorIdentity)) return message.actorIdentity;
  if (actorLabel(conversation.actorIdentity)) return conversation.actorIdentity;
  return undefined;
}

export function transcriptMessagePerson(
  conversation: ThreadTranscript,
  message: TranscriptViewMessage,
): Person | undefined {
  const person = personFromActor(transcriptMessageActor(conversation, message));
  return person
    ? { ...person, name: transcriptMessageActorLabel(conversation, message) }
    : undefined;
}

export function transcriptMessageActorLabel(
  conversation: ThreadTranscript,
  message: TranscriptViewMessage,
): string {
  const kind = transcriptRoleKind(message.role);
  if (kind === "assistant") return getDashboardAgentName();
  if (kind === "user") {
    if (message.fromParentAgent) {
      return conversation.kind === "artifact" ? "Brief" : "Parent agent";
    }
    const actor = transcriptMessageActor(conversation, message);
    return actor?.fullName?.trim() || (actorLabel(actor) ?? "User");
  }
  if (kind === "system") return "System";
  if (kind === "tool") return "Tool";
  return message.role || "Unknown";
}

function transcriptPartBytes(part: TranscriptViewPart): number {
  return part.type === "text" && part.text
    ? new TextEncoder().encode(part.text).byteLength
    : 0;
}

export function summarizeMessages(
  conversation: ThreadTranscript,
): MessageSummary {
  const items: MessageSummaryItem[] = [];

  for (const message of transcriptSource(conversation)) {
    if (!isThreadMessage(message)) continue;
    items.push({
      author: transcriptMessageActorLabel(conversation, message),
      bytes: message.parts.reduce(
        (sum, part) => sum + transcriptPartBytes(part),
        0,
      ),
    });
  }

  return { items, total: items.length };
}

export function summarizeTurns(
  conversation: ThreadTranscript,
): MessageSummary | undefined {
  const messages = transcriptSource(conversation);
  const userMessages = messages.filter(
    (message) =>
      transcriptRoleKind(message.role) === "user" && isThreadMessage(message),
  );
  if (userMessages.length > 0) {
    return {
      items: userMessages.map((message) => ({
        author: transcriptMessageActorLabel(conversation, message),
        bytes: message.parts.reduce(
          (sum, part) => sum + transcriptPartBytes(part),
          0,
        ),
      })),
      total: userMessages.length,
    };
  }

  return undefined;
}

export function formatCompactNumber(value: number | undefined): string {
  return formatNumber(value);
}

export function formatActivityChartAverage(value: number | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return "0";
  }
  if (value < 10) {
    return (Math.round(value * 10) / 10).toFixed(1).replace(/\.0$/, "");
  }
  return formatCompactNumber(value);
}

export type TokenUsageSummary = {
  cachedInputTokens?: number | undefined;
  cacheCreationTokens?: number | undefined;
  inputTokens?: number | undefined;
  outputTokens?: number | undefined;
  providerTotalTokens?: number;
  reasoningTokens?: number | undefined;
  totalTokens: number;
};

export type CostUsageSummary = {
  cacheRead?: number | undefined;
  cacheWrite?: number | undefined;
  input?: number | undefined;
  output?: number | undefined;
  total: number;
};

export function summarizeUsage(
  usage: ThreadUsage | undefined,
): TokenUsageSummary | undefined {
  if (!usage) return undefined;
  const summary: TokenUsageSummary = { totalTokens: 0 };

  summary.reasoningTokens = getFiniteTokenCount(usage.reasoningTokens);
  const componentTotal = getUsageComponentTotal(usage);
  if (componentTotal !== undefined) {
    summary.totalTokens = componentTotal;
    summary.inputTokens = getFiniteTokenCount(usage.inputTokens);
    summary.outputTokens = getFiniteTokenCount(usage.outputTokens);
    summary.cachedInputTokens = getFiniteTokenCount(usage.cachedInputTokens);
    summary.cacheCreationTokens = getFiniteTokenCount(
      usage.cacheCreationTokens,
    );
  } else {
    const providerTotal = getFiniteTokenCount(usage.totalTokens);
    if (providerTotal !== undefined) {
      summary.totalTokens = providerTotal;
      summary.providerTotalTokens = providerTotal;
    }
  }

  return summary.totalTokens > 0 ? summary : undefined;
}

export function summarizeModelUsage(
  modelUsage: ThreadModelUsage[] | undefined,
): TokenUsageSummary | undefined {
  if (!modelUsage?.length) return undefined;
  const summary: TokenUsageSummary = { totalTokens: 0 };
  for (const item of modelUsage) {
    const model = summarizeUsage(item.usage);
    if (!model) continue;
    summary.totalTokens += model.totalTokens;
    for (const field of [
      "inputTokens",
      "outputTokens",
      "cachedInputTokens",
      "cacheCreationTokens",
      "reasoningTokens",
    ] as const) {
      const value = model[field];
      if (value !== undefined) summary[field] = (summary[field] ?? 0) + value;
    }
  }
  return summary.totalTokens > 0 ? summary : undefined;
}

export function formatTokenSummary(
  summary: TokenUsageSummary | undefined,
): string {
  return summary ? `${formatNumber(summary.totalTokens)} tokens` : "";
}

export function formatUsageTotal(usage: ThreadUsage | undefined): string {
  return formatTokenSummary(summarizeUsage(usage));
}

function getFiniteCost(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : undefined;
}

function addCost(left: number, right: number): number {
  return Math.round((left + right) * 1e12) / 1e12;
}

export function summarizeCost(
  usage: ThreadUsage | undefined,
): CostUsageSummary | undefined {
  if (!usage?.cost) return undefined;
  const summary: CostUsageSummary = { total: 0 };
  const cost = usage.cost;
  const total = getFiniteCost(cost.total);
  const components = {
    input: getFiniteCost(cost.input),
    output: getFiniteCost(cost.output),
    cacheRead: getFiniteCost(cost.cacheRead),
    cacheWrite: getFiniteCost(cost.cacheWrite),
  };
  const componentTotal = Object.values(components).reduce<number>(
    (sum, value) => sum + (value ?? 0),
    0,
  );
  summary.total = addCost(summary.total, total ?? componentTotal);
  summary.input = components.input;
  summary.output = components.output;
  summary.cacheRead = components.cacheRead;
  summary.cacheWrite = components.cacheWrite;
  return total !== undefined || componentTotal > 0 ? summary : undefined;
}

export function summarizeModelCost(
  modelUsage: ThreadModelUsage[] | undefined,
): CostUsageSummary | undefined {
  let total: number | undefined;
  for (const item of modelUsage ?? []) {
    const summary = summarizeCost(item.usage);
    if (summary) total = addCost(total ?? 0, summary.total);
  }
  return total === undefined ? undefined : { total };
}

export function formatCostSummary(
  summary: CostUsageSummary | undefined,
): string {
  if (!summary) return "";
  const maximumFractionDigits =
    summary.total > 0 && summary.total < 0.01 ? 4 : 2;
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits,
  }).format(summary.total);
}

export function formatCostBreakdown(
  summary: CostUsageSummary | undefined,
): string {
  if (!summary) return "";
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 4,
  }).format(summary.total);
}

export function formatCostTotal(usage: ThreadUsage | undefined): string {
  return formatCostSummary(summarizeCost(usage));
}

export function totalThreadCost(
  summary: CostUsageSummary | undefined,
  auxiliaryCosts: ThreadAuxiliaryCosts | undefined,
): CostUsageSummary | undefined {
  if (!summary && !auxiliaryCosts) return undefined;
  return {
    ...summary,
    total: addCost(summary?.total ?? 0, auxiliaryCosts?.costUsd ?? 0),
  };
}

export function formatThreadCostTotal(
  usage: ThreadUsage | undefined,
  auxiliaryCosts: ThreadAuxiliaryCosts | undefined,
): string {
  return formatCostSummary(
    totalThreadCost(summarizeCost(usage), auxiliaryCosts),
  );
}

export function formatThreadDuration(
  conversation: Pick<Thread, "cumulativeDurationMs">,
): string {
  return formatRuntime(conversation.cumulativeDurationMs) || "none";
}

function compareTimeDesc(a: string | undefined, b: string | undefined): number {
  return (parseTime(b) ?? 0) - (parseTime(a) ?? 0);
}

export function threadDetailTitle(
  detail:
    | Pick<ThreadTranscript, "agentTree" | "displayTitle" | "kind">
    | undefined,
): string | undefined {
  const title = detail?.displayTitle?.trim() || undefined;
  const label = detail?.agentTree?.at(-1)?.label;
  return detail?.kind === "thread" ? (title ?? label) : (label ?? title);
}

export function threadDisplayTitle(conversation: Thread | undefined): string {
  return conversation?.displayTitle ?? "Thread";
}

export function actorLabel(
  actor: ActorIdentity | undefined,
): string | undefined {
  const email = actor?.email?.trim() || undefined;
  const fullName = actor?.fullName?.trim() || undefined;
  const slackUserName = actor?.slackUserName?.trim() || undefined;
  return email ?? fullName ?? slackUserName ?? actor?.slackUserId;
}

export function threadActorLabel(
  conversation: Thread | undefined,
): string | undefined {
  return actorLabel(conversation?.actorIdentity);
}

export function threadIdentityMeta(
  conversation: Thread | undefined,
  threadId: string | undefined,
): string {
  const id = threadId ?? conversation?.id;
  const actor = threadActorLabel(conversation);
  if (!id) return actor ?? "";
  return actor ? `${actor} · ${id}` : id;
}

export function slackLocationLabel(
  input: Pick<
    ThreadSummaryReport,
    "channel" | "channelName" | "channelNameRedacted"
  >,
  options: { includeId?: boolean } = {},
): string | undefined {
  const channelId = input.channel;
  if (!channelId) return undefined;

  const includeId = options.includeId ?? true;
  const idSuffix = includeId ? ` (${channelId})` : "";
  if (input.channelNameRedacted && input.channelName) {
    return `${input.channelName}${idSuffix}`;
  }
  const name = input.channelName?.replace(/^#/, "");
  if (channelId.startsWith("D")) {
    return `Direct Message${idSuffix}`;
  }

  if (channelId.startsWith("C")) {
    return name ? `#${name}${idSuffix}` : `Public Channel${idSuffix}`;
  }

  if (channelId.startsWith("G")) {
    if (name?.startsWith("mpdm-")) return `Group DM${idSuffix}`;
    return `Private Channel${idSuffix}`;
  }

  return name ? `${name}${idSuffix}` : channelId;
}

export function unavailableTranscriptLabel(
  conversation: ThreadTranscript,
): string {
  if (conversation.eventHistory.status === "redacted") {
    return "Transcript hidden because this thread is not public.";
  }
  if (conversation.eventHistory.status === "expired") {
    return "Transcript expired for this thread.";
  }
  if (threadTurnIsActive(conversation)) {
    return "Transcript pending while this thread is active.";
  }
  return "Transcript unavailable for this thread.";
}

export function peoplePath(email: string): string {
  return `/people/${encodeURIComponent(email)}`;
}

export function memoryPath(memoryId: string): string {
  return `/memories/${encodeURIComponent(memoryId)}`;
}

export function locationPath(locationId: string): string {
  return `/system/locations/${encodeURIComponent(locationId)}`;
}

export function workspacePath(workspaceId: string): string {
  return `/system/workspaces/${encodeURIComponent(workspaceId)}`;
}

export type AutomationTab = "overview" | "runs" | "versions" | "edit";

export function automationPath(
  automationId: string,
  tab: AutomationTab = "overview",
): string {
  const base = `/automations/${encodeURIComponent(automationId)}`;
  return tab === "overview" ? base : `${base}/${tab}`;
}

function prettyJson(text: string): string | undefined {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  try {
    return JSON.stringify(JSON.parse(trimmed), null, 2);
  } catch {
    return undefined;
  }
}

function prettyJsonl(text: string): string | undefined {
  const lines = text
    .trim()
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0);
  if (lines.length < 2) return undefined;

  const formatted: string[] = [];
  for (const line of lines) {
    const json = prettyJson(line);
    if (!json) return undefined;
    formatted.push(json);
  }
  return formatted.join("\n");
}

export function prettyJsonData(text: string): string | undefined {
  return prettyJson(text) ?? prettyJsonl(text);
}

export function detectOutputLanguage(text: string): BundledLanguage {
  const trimmed = text.trim();
  if (!trimmed) return "markdown";
  try {
    JSON.parse(trimmed);
    return "json";
  } catch {}
  if (prettyJsonl(trimmed)) return "json";
  return "markdown";
}

export function buildThreads(summaries: ThreadFeedItem[]): Thread[] {
  return summaries
    .map((summary) => ({
      activityPreview: summary.activityPreview,
      summary: summary.summary,
      media: summary.media,
      links: summary.links,
      sidebarAnnotations: summary.sidebarAnnotations,
      archivedAt: summary.archivedAt,
      pinnedAt: summary.pinnedAt,
      pinPosition: summary.pinPosition,
      auxiliaryCosts: summary.auxiliaryCosts,
      channel: summary.channel,
      channelName: summary.channelName,
      channelNameRedacted: summary.channelNameRedacted,
      canContinueInSlack: summary.canContinueInSlack,
      deliveryPaused: summary.deliveryPaused,
      leaveEndsAccess: summary.leaveEndsAccess,
      joined: summary.joined,
      childAgentTotals: summary.childAgentTotals,
      cumulativeDurationMs: summary.cumulativeDurationMs,
      cumulativeUsage: summary.cumulativeUsage,
      displayTitle: summary.displayTitle,
      id: summary.threadId,
      isParticipant: summary.isParticipant,
      lastMessageAt: summary.lastMessageAt,
      lastProgressAt: summary.lastProgressAt,
      lastSeenAt: summary.lastSeenAt,
      locationId: summary.locationId,
      locationUrl: summary.locationUrl,
      actorIdentity: summary.actorIdentity,
      participants: summary.participants,
      sentryTraceUrl: summary.sentryTraceUrl,
      startedAt: summary.startedAt,
      status: summary.status,
      treeState: summary.treeState,
      watching: summary.watching,
      turnActive: summary.turnActive,
      surface: summary.surface,
      traceId: summary.traceId,
      isPriority: summary.isPriority,
      kind: summary.kind,
      parentThreadId: summary.parentThreadId,
      threads: summary.threads && buildThreads(summary.threads),
      omittedThreadCount: summary.omittedThreadCount,
      visibility: summary.visibility,
      space: summary.space,
    }))
    .sort((a, b) => compareTimeDesc(a.lastSeenAt, b.lastSeenAt));
}

export function threadFromDetail(
  detail: ThreadTranscript | undefined,
): Thread | undefined {
  if (!detail) return undefined;
  const conversation = buildThreads([detail])[0];
  return conversation
    ? { ...conversation, displayTitle: detail.displayTitle }
    : undefined;
}

export function stringifyPartValue(value: unknown): string {
  if (value == null || value === "") return "";
  if (typeof value === "string") return prettyJsonData(value) ?? value;
  return JSON.stringify(value, null, 2) ?? "";
}
