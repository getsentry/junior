import type { AppContext } from "@/app/context-types";
import type { Button, KnownBlock, ModalView } from "@slack/types";
import * as z from "zod";
import {
  getDashboardThreadLink,
  getDashboardInboxItemLink,
  getDashboardInboxItemSnoozeLink,
} from "@/chat/dashboard-link";
import { isInboxItemForEveryone } from "@/inbox/access";
import {
  INBOX_ITEM_REPLIED_REASON,
  type InboxItem,
  type InboxItemAssignee,
} from "@/inbox/store";
import {
  escapeSlackMrkdwnText,
  normalizeSlackReplyMarkdown,
} from "@/chat/slack/mrkdwn";
import {
  buildSlackUserInputForm,
  slackUserInputAnswerNote,
  slackUserInputText,
} from "@/chat/slack/user-input";
import { buttonUserInputField } from "@/inbox/user-input-request";
import { safeLinkUrl } from "@/net/link-url";
import { inboxItemQuestion } from "@/inbox/request";
import { subjectKindActionLabel, subjectKindActions } from "@/inbox/subjects";
import { SLACK_MAX_MARKDOWN_CHARS } from "./limits";
import { inboxItemHeadline } from "@/inbox/subject-heads";

export const SLACK_INBOX_ITEM_VIEW_ID = "junior_review_item";
const ACTION_ID_PREFIX = "junior_review_item:";
const CHOICE_ACTION_ID_PREFIX = `${ACTION_ID_PREFIX}choice:`;
const ANSWER_ACTION_ID = `${ACTION_ID_PREFIX}answer`;
const KIND_ACTION_ID_PREFIX = `${ACTION_ID_PREFIX}action:`;
const DISMISS_ACTION_ID = `${ACTION_ID_PREFIX}dismiss`;
const SNOOZE_ACTION_ID = `${ACTION_ID_PREFIX}snooze`;
const MAX_BODY_CHARS = 3_000;
const MAX_RELATED_CHARS = 3_000;
const RELATED_SEPARATOR = " · ";
const MAX_CONTEXT_CHARS = 3_000;

function plainText(text: string) {
  return { type: "plain_text" as const, text, emoji: true };
}

function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

function personName(person: InboxItemAssignee): string {
  return escapeSlackMrkdwnText(person.displayName ?? person.email);
}

function assigneeText(item: InboxItem): string {
  const names = [
    ...(isInboxItemForEveryone(item) ? ["Everyone"] : []),
    ...item.assignees.map(personName),
  ];
  return `For ${names.join(", ")}`;
}

function titleText(item: InboxItem, subjectUrl: string | undefined): string {
  const href = safeLinkUrl(subjectUrl);
  const title = inboxItemHeadline(item);
  return href ? `**${markdownLink(title, href)}**` : `**${title}**`;
}

function markdownLink(label: string, href: string): string {
  const text = label.replace(/[[\]\\]/g, "\\$&");
  return `[${text}](${href.replaceAll("(", "%28").replaceAll(")", "%29")})`;
}

function relatedText(
  app: Pick<AppContext, "config">,
  item: InboxItem,
): string | undefined {
  const links = new Map<string, string>();
  let length = 0;
  for (const entry of item.request?.related ?? []) {
    const href = safeLinkUrl(
      entry.url ??
        (entry.conversationId
          ? getDashboardThreadLink(app, entry.conversationId)
          : undefined),
    );
    const key = href ?? entry.label;
    if (links.has(key)) continue;
    const link = href
      ? markdownLink(entry.label, href)
      : escapeSlackMrkdwnText(entry.label);
    if (length + link.length > MAX_RELATED_CHARS) continue;
    length += link.length + RELATED_SEPARATOR.length;
    links.set(key, link);
  }
  return links.size
    ? `Related: ${[...links.values()].join(RELATED_SEPARATOR)}`
    : undefined;
}

function itemText(
  app: Pick<AppContext, "config" | "plugins">,
  item: InboxItem,
  subjectUrl: string | undefined,
): string {
  const question = inboxItemQuestion(item.request);
  const related = relatedText(app, item);
  const fromFields = question !== undefined && !question.question;
  const render = (bodyChars: number) =>
    normalizeSlackReplyMarkdown(
      app,
      [
        ...(fromFields ? [] : [titleText(item, subjectUrl)]),
        ...(fromFields || question?.question === item.body
          ? []
          : [truncate(item.body, bodyChars)]),
        ...(related ? [related] : []),
        ...(question ? [slackUserInputText(app, question)] : []),
      ].join("\n\n"),
    );
  const bodyChars = Math.min(item.body.length, MAX_BODY_CHARS);
  const text = render(bodyChars);
  const overflow = text.length - SLACK_MAX_MARKDOWN_CHARS;
  return overflow > 0 ? render(bodyChars - overflow) : text;
}

function controls(
  app: Pick<AppContext, "config" | "plugins">,
  item: InboxItem,
): Button[] {
  const snoozeUrl = getDashboardInboxItemSnoozeLink(app, item.id);
  const quiet: Button[] = [
    {
      type: "button",
      action_id: DISMISS_ACTION_ID,
      text: plainText("Dismiss"),
      value: item.id,
    },
    ...(snoozeUrl
      ? [
          {
            type: "button" as const,
            action_id: SNOOZE_ACTION_ID,
            text: plainText("Snooze"),
            url: snoozeUrl,
          },
        ]
      : []),
  ];
  if (item.kind === "notice") return quiet;
  const question = inboxItemQuestion(item.request);
  if (!question) {
    return [
      ...quiet,
      ...subjectKindActions(item.subject.kind, app.plugins).map(
        (action): Button => ({
          type: "button",
          action_id: `${KIND_ACTION_ID_PREFIX}${action.id}`,
          style: "primary",
          text: plainText(action.label),
          value: item.id,
        }),
      ),
    ];
  }
  const buttonField = buttonUserInputField(question);
  if (!buttonField) {
    return [
      ...quiet,
      {
        type: "button",
        action_id: ANSWER_ACTION_ID,
        style: "primary",
        text: plainText("Answer"),
        value: item.id,
      },
    ];
  }
  return [
    ...quiet,
    ...buttonField.options.map((option, index): Button => ({
      type: "button",
      action_id: `${CHOICE_ACTION_ID_PREFIX}${index}`,
      ...(option.recommended ? { style: "primary" as const } : undefined),
      text: plainText(option.label),
      value: JSON.stringify({ itemId: item.id, label: option.label }),
    })),
    ...(buttonField.options.length > 1
      ? [
          {
            type: "button" as const,
            action_id: ANSWER_ACTION_ID,
            text: plainText("Other…"),
            value: item.id,
          },
        ]
      : []),
  ];
}

function closedNote(app: Pick<AppContext, "plugins">, item: InboxItem): string {
  const who = item.closedBy ? personName(item.closedBy) : undefined;
  if (item.closeReason === INBOX_ITEM_REPLIED_REASON) {
    return `${who ?? "A person"} replied in the thread`;
  }
  const action = subjectKindActionLabel(
    item.subject.kind,
    app.plugins,
    item.closeAction,
  );
  if (item.status === "done" && action && who) {
    return `${who} chose *${escapeSlackMrkdwnText(action)}*`;
  }
  const question = inboxItemQuestion(item.request);
  if (item.status === "done" && question && item.answer && item.answeredBy) {
    return slackUserInputAnswerNote({
      answer: item.answer,
      request: question,
      who: personName(item.answeredBy),
    });
  }
  if (who) {
    return item.status === "done"
      ? `${who} marked this done`
      : `${who} dismissed this`;
  }
  const status = item.status === "done" ? "Closed as done" : "Dismissed";
  return item.closeReason
    ? `${status}: ${escapeSlackMrkdwnText(item.closeReason)}`
    : status;
}

export function buildSlackInboxItemCard(
  app: Pick<AppContext, "config" | "plugins">,
  item: InboxItem,
  subjectUrl: string | undefined,
): {
  blocks: KnownBlock[];
  text: string;
} {
  const text = itemText(app, item, subjectUrl);
  const link = getDashboardInboxItemLink(app, item.id);
  const details = [
    item.status === "open" ? assigneeText(item) : closedNote(app, item),
    ...(link ? [`<${link}|Open in the Inbox>`] : []),
  ].map((part) => ({
    type: "mrkdwn" as const,
    text: truncate(part, MAX_CONTEXT_CHARS),
  }));
  return {
    blocks: [
      { type: "markdown", text },
      { type: "context", elements: details },
      ...(item.status === "open"
        ? [{ type: "actions" as const, elements: controls(app, item) }]
        : []),
    ],
    text: `Inbox item: ${inboxItemHeadline(item)}`,
  };
}

export function buildHiddenSlackInboxItemCard(
  app: Pick<AppContext, "config">,
  item: InboxItem,
): {
  blocks: KnownBlock[];
  text: string;
} {
  const link = getDashboardInboxItemLink(app, item.id);
  const text = link
    ? `This inbox item is not shown in this thread. <${link}|Open the Inbox>.`
    : "This inbox item is not shown in this thread.";
  return {
    blocks: [{ type: "context", elements: [{ type: "mrkdwn", text }] }],
    text: "Inbox item",
  };
}

export type SlackInboxItemClick =
  | { kind: "action"; itemId: string; action: string }
  | { kind: "choice"; itemId: string; label: string }
  | { kind: "answer"; itemId: string }
  | { kind: "dismiss"; itemId: string };

const choiceValueSchema = z.object({
  itemId: z.string().min(1),
  label: z.string().min(1),
});

function parseChoiceValue(
  value: string,
): z.output<typeof choiceValueSchema> | undefined {
  try {
    const parsed = choiceValueSchema.safeParse(JSON.parse(value));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

export function parseSlackInboxItemClick(action: {
  action_id?: string | undefined;
  value?: string | undefined;
}): SlackInboxItemClick | undefined {
  const value = action.value?.trim();
  if (!value || !action.action_id?.startsWith(ACTION_ID_PREFIX)) {
    return undefined;
  }
  if (action.action_id.startsWith(KIND_ACTION_ID_PREFIX)) {
    const id = action.action_id.slice(KIND_ACTION_ID_PREFIX.length);
    return id ? { kind: "action", itemId: value, action: id } : undefined;
  }
  if (action.action_id.startsWith(CHOICE_ACTION_ID_PREFIX)) {
    const choice = parseChoiceValue(value);
    return choice ? { kind: "choice", ...choice } : undefined;
  }
  if (action.action_id === ANSWER_ACTION_ID) {
    return { kind: "answer", itemId: value };
  }
  if (action.action_id === DISMISS_ACTION_ID) {
    return { kind: "dismiss", itemId: value };
  }
  return undefined;
}

const formTargetSchema = z.object({
  channelId: z.string(),
  itemId: z.string(),
  messageTs: z.string(),
  threadTs: z.string(),
});

type SlackInboxItemFormTarget = z.output<typeof formTargetSchema>;

export function buildSlackInboxItemModal(
  item: InboxItem,
  target: SlackInboxItemFormTarget,
): ModalView | undefined {
  const question = inboxItemQuestion(item.request);
  if (!question) return undefined;
  return buildSlackUserInputForm(question, {
    callbackId: SLACK_INBOX_ITEM_VIEW_ID,
    privateMetadata: JSON.stringify(target),
  });
}

export function parseSlackInboxItemFormTarget(
  privateMetadata: string | undefined,
): SlackInboxItemFormTarget | undefined {
  try {
    const parsed = formTargetSchema.safeParse(
      JSON.parse(privateMetadata ?? ""),
    );
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}
