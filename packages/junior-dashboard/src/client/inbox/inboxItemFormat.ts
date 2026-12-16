import * as z from "zod";
import {
  ASK_TOOL_NAMES,
  inboxItemQuestion,
  normalizeUserInputAnswer,
  USER_INPUT_NOTE,
  type InboxItemPayload,
  type UserInputRequest,
} from "@sentry/junior/api/schema";

import { threadPath } from "../threads/threadRoutes";
import { withoutStandaloneUrl } from "../display-text/DisplayText";
import { automationPath } from "../format";
import { displayPlainText } from "../display-text/plainText";

export function inboxItemPath(id: string): string {
  return `/inbox?item=${encodeURIComponent(id)}`;
}

export function inboxRowPath(
  item: Pick<InboxItemPayload, "id" | "status">,
): string {
  const view = item.status === "open" ? "inbox" : "done";
  return `/inbox?view=${view}&item=${encodeURIComponent(item.id)}`;
}

export function inboxItemSubjectHref(url: string): string | undefined {
  try {
    const { protocol } = new URL(url);
    return protocol === "https:" || protocol === "http:" ? url : undefined;
  } catch {
    return undefined;
  }
}

export function inboxItemText(
  item: Pick<InboxItemPayload, "body" | "subject">,
): string {
  return item.subject?.url
    ? withoutStandaloneUrl(item.body, item.subject.url)
    : item.body;
}

export function inboxItemStatusLabel(item: InboxItemPayload): string {
  if (item.status === "open") {
    if (item.kind === "notice") return "Notice";
    return inboxItemQuestion(item.request)
      ? "Needs an answer"
      : "Waiting on you";
  }
  return item.status === "done" ? "Done" : "Dismissed";
}

export function inboxItemTitleText(
  item: Pick<InboxItemPayload, "mentions" | "title">,
): string {
  return displayPlainText(item.title, item.mentions);
}

const executeToolInputSchema = z.object({ tool_name: z.string() });
const addedItemSchema = z.object({
  item: z.object({
    id: z.string().min(1),
    subject: z.object({ id: z.string().min(1) }).optional(),
  }),
});

export type InboxItemAsk = { itemId: string; questionId: string };

function addedItemAsk(output: unknown): InboxItemAsk | undefined {
  let value = output;
  if (typeof output === "string") {
    try {
      value = JSON.parse(output);
    } catch {
      return undefined;
    }
  }
  const item = addedItemSchema.safeParse(value).data?.item;
  return item && { itemId: item.id, questionId: item.subject?.id ?? item.id };
}

export function inboxItemAskFromToolCall(call: {
  input?: unknown;
  name: string;
  output?: unknown;
  status: string;
}): InboxItemAsk | undefined {
  if (call.status !== "completed") return undefined;
  const toolName =
    call.name === "executeTool"
      ? executeToolInputSchema.safeParse(call.input).data?.tool_name
      : call.name;
  if (!toolName || !ASK_TOOL_NAMES.has(toolName)) return undefined;
  return addedItemAsk(call.output);
}

export function inboxItemIdFromToolCall(
  call: Parameters<typeof inboxItemAskFromToolCall>[0],
): string | undefined {
  return inboxItemAskFromToolCall(call)?.itemId;
}

export function answerRows(
  request: UserInputRequest,
  answer: NonNullable<InboxItemPayload["answer"]>,
): Array<{ label: string; value: string }> {
  const normalized = normalizeUserInputAnswer(request, answer);
  const rows = request.fields.flatMap((field) => {
    const values = normalized.values[field.id];
    return values?.length
      ? [{ label: field.label, value: values.join(", ") }]
      : [];
  });
  if (normalized.other) {
    rows.push({ label: USER_INPUT_NOTE.label, value: normalized.other });
  }
  return rows;
}

export function answerLine(
  request: UserInputRequest,
  answer: NonNullable<InboxItemPayload["answer"]>,
): string {
  return answerRows(request, answer)
    .map((row) => row.value)
    .join(" · ");
}

export function itemThreadHidden(
  item: Pick<InboxItemPayload, "owner" | "rootThreadId">,
): boolean {
  return item.owner.kind === "conversation" && !item.rootThreadId;
}

export function itemThreadId(
  item: Pick<InboxItemPayload, "owner" | "rootThreadId">,
): string | undefined {
  return item.owner.kind === "conversation" && !itemThreadHidden(item)
    ? item.owner.id
    : undefined;
}

export function itemOwnerPath(
  item: Pick<InboxItemPayload, "id" | "owner" | "rootThreadId" | "status">,
  options?: Parameters<typeof threadPath>[1],
): string {
  if (item.owner.kind === "automation") return automationPath(item.owner.id);
  return itemThreadHidden(item)
    ? inboxRowPath(item)
    : threadPath(item.owner.id, options);
}

export function itemOwnerLinkLabel(
  item: Pick<InboxItemPayload, "owner">,
): string {
  return item.owner.kind === "automation" ? "Open automation" : "Open thread";
}

export function itemStackKey(item: InboxItemPayload): string {
  return item.rootThreadId ?? `${item.owner.kind}:${item.owner.id}`;
}

export type InboxBundle = {
  key: string;
  threadId?: string;
  items: InboxItemPayload[];
  newest: InboxItemPayload;
  needsYou: boolean;
  waitingSince: string;
};

function inboxOrder(a: InboxItemPayload, b: InboxItemPayload): number {
  if (a.kind !== b.kind) return a.kind === "action" ? -1 : 1;
  const age = Date.parse(a.createdAt) - Date.parse(b.createdAt);
  if (age !== 0) return age;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export function itemNeedsViewer(item: InboxItemPayload): boolean {
  return (
    item.status === "open" &&
    item.kind === "action" &&
    item.canAct &&
    !item.assignedToEveryone
  );
}

export function itemUpForGrabs(item: InboxItemPayload): boolean {
  return (
    item.status === "open" &&
    item.kind === "action" &&
    item.canAct &&
    item.assignedToEveryone
  );
}

export function inboxBundles(
  items: readonly InboxItemPayload[],
): InboxBundle[] {
  const byStack = new Map<string, InboxItemPayload[]>();
  for (const item of items) {
    const key = itemStackKey(item);
    byStack.set(key, [...(byStack.get(key) ?? []), item]);
  }
  const bundles = [...byStack].map(([key, group]) => {
    const sorted = [...group].sort(inboxOrder);
    const waiting = sorted.filter(itemNeedsViewer);
    const newest = sorted.reduce((latest, item) =>
      Date.parse(item.createdAt) > Date.parse(latest.createdAt) ? item : latest,
    );
    const since = Math.min(
      ...(waiting.length > 0 ? waiting : sorted).map((item) =>
        Date.parse(item.createdAt),
      ),
    );
    return {
      threadId: sorted[0]!.rootThreadId,
      items: sorted,
      key,
      newest,
      needsYou: waiting.length > 0,
      waitingSince: new Date(since).toISOString(),
    };
  });
  return bundles.sort(
    (a, b) =>
      Number(b.needsYou) - Number(a.needsYou) ||
      Date.parse(a.waitingSince) - Date.parse(b.waitingSince) ||
      a.key.localeCompare(b.key),
  );
}
