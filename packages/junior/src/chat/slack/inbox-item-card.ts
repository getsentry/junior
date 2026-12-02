import type { AppContext } from "@/app/context-types";
import type { Button, KnownBlock, ModalView } from "@slack/types";
import * as z from "zod";
import {
  getDashboardConversationLink,
  getDashboardInboxItemLink,
  getDashboardInboxItemSnoozeLink,
} from "@/chat/dashboard-link";
import { isInboxItemForEveryone } from "@/chat/inbox-items/access";
import {
  INBOX_ITEM_REPLIED_REASON,
  type InboxItem,
  type InboxItemAssignee,
} from "@/chat/inbox-items/store";
import {
  escapeSlackMrkdwnText,
  normalizeSlackReplyMarkdown,
} from "@/chat/slack/mrkdwn";
import {
  buildSlackUserInputForm,
  slackUserInputAnswerNote,
  slackUserInputText,
} from "@/chat/slack/user-input";
import { buttonUserInputField } from "@/chat/inbox-items/user-input-request";
import { safeLinkUrl } from "@/net/link-url";
import { inboxItemQuestion } from "@/chat/inbox-items/request";
import {
  subjectKindActionLabel,
  subjectKindActions,
} from "@/chat/inbox-items/subjects";
import { SLACK_MAX_MARKDOWN_CHARS } from "./limits";
import { inboxItemHeadline } from "@/chat/inbox-items/subject-heads";

// Posted Slack cards and open forms keep the ids that they were sent with,
// so these ids keep the name from before Review items became Inbox items.
/** Callback id of the modal form that answers an Inbox item. */
export const SLACK_INBOX_ITEM_VIEW_ID = "junior_review_item";
const ACTION_ID_PREFIX = "junior_review_item:";
const CHOICE_ACTION_ID_PREFIX = `${ACTION_ID_PREFIX}choice:`;
const ANSWER_ACTION_ID = `${ACTION_ID_PREFIX}answer`;
const KIND_ACTION_ID_PREFIX = `${ACTION_ID_PREFIX}action:`;
const DISMISS_ACTION_ID = `${ACTION_ID_PREFIX}dismiss`;
// A link: Slack sends its click too, with no value, and nothing reads it.
const SNOOZE_ACTION_ID = `${ACTION_ID_PREFIX}snooze`;
// Slack allows 12,000 characters in all markdown blocks of one message.
const MAX_BODY_CHARS = 3_000;
// The related links leave room for the body and the question.
const MAX_RELATED_CHARS = 3_000;
const RELATED_SEPARATOR = " · ";
// Slack allows 3,000 characters in one context element.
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

/**
 * Link the title to the subject. A plugin rewrite skips text in a link, so
 * it cannot guess another URL for a reference in the title, such as an
 * issue URL for a pull request.
 */
function titleText(item: InboxItem, subjectUrl: string | undefined): string {
  const href = safeLinkUrl(subjectUrl);
  const title = inboxItemHeadline(item);
  return href ? `**${markdownLink(title, href)}**` : `**${title}**`;
}

function markdownLink(label: string, href: string): string {
  const text = label.replace(/[[\]\\]/g, "\\$&");
  return `[${text}](${href.replaceAll("(", "%28").replaceAll(")", "%29")})`;
}

/**
 * The item's related links as one line of plain links. They show on the
 * card but never decide it, so the title does not link to them. A link
 * that shows twice shows once.
 */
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
          ? getDashboardConversationLink(app, entry.conversationId)
          : undefined),
    );
    const key = href ?? entry.label;
    if (links.has(key)) continue;
    const link = href
      ? markdownLink(entry.label, href)
      : escapeSlackMrkdwnText(entry.label);
    // The Inbox shows every link, so a link that would make the line too
    // long for the card is left out.
    if (length + link.length > MAX_RELATED_CHARS) continue;
    length += link.length + RELATED_SEPARATOR.length;
    links.set(key, link);
  }
  return links.size
    ? `Related: ${[...links.values()].join(RELATED_SEPARATOR)}`
    : undefined;
}

/**
 * The title, body, related links, and question of an item, in Slack markdown. The card is
 * one message that changes in place, so it cannot post the rest of a long
 * item as another message. When the whole item is over Slack's markdown
 * limit, the body gets shorter, and the Inbox shows all of it.
 */
function itemText(
  app: Pick<AppContext, "config" | "plugins">,
  item: InboxItem,
  subjectUrl: string | undefined,
): string {
  const question = inboxItemQuestion(item.request);
  const related = relatedText(app, item);
  // The title and body of a question without a shared question come from
  // its fields' own questions, which the card shows below.
  const fromFields = question !== undefined && !question.question;
  // The title links the subject, so a body that is only its link shows once.
  const bodyIsSubjectLink =
    subjectUrl !== undefined && item.body.trim() === subjectUrl;
  const render = (bodyChars: number) =>
    normalizeSlackReplyMarkdown(
      app,
      [
        ...(fromFields ? [] : [titleText(item, subjectUrl)]),
        // A plugin item asks its body as the question, so it shows once.
        ...(fromFields || question?.question === item.body || bodyIsSubjectLink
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

/**
 * The card's buttons, in the order of every Inbox card: Dismiss, Snooze,
 * then the main action. A Slack message looks the same to everyone, so
 * Snooze opens the item's snooze form in the dashboard, where the snooze
 * hides it for the person who clicked only.
 */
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
  // A notice has nothing to answer, and it can close by itself, so a person
  // can only dismiss or snooze it.
  if (item.kind === "notice") return quiet;
  const question = inboxItemQuestion(item.request);
  if (!question) {
    // The item's kind can put its own buttons on it, such as Resume. Each
    // is the card's main action. The plugin does the work and reads no
    // words.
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
      // Slack requires a unique action_id for each element in one message.
      action_id: `${CHOICE_ACTION_ID_PREFIX}${index}`,
      ...(option.recommended ? { style: "primary" as const } : undefined),
      text: plainText(option.label),
      // The label goes with the click, so a click on a stale card cannot
      // pick another option after the request changes.
      value: JSON.stringify({ itemId: item.id, label: option.label }),
    })),
    // A card posted before kinds had actions shows a plugin's action, such
    // as Resume, as its one choice, with no Other….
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

/** The note that replaces the controls of a closed item. */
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

/**
 * Render an Inbox item as one Slack message. An open item shows its
 * controls: one button per choice when one click can answer it, an Answer
 * button that opens a form otherwise, the buttons of its kind for an action
 * item without a question, and only Dismiss and Snooze for a notice. A
 * closed item shows a note instead, so nobody can act on it again.
 */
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
  // Each part is its own element, so a long answer note cannot push the
  // element over the Slack limit and make the card update fail.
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

/** Render a card for a thread that the item is no longer linked to. */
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

/** One click on an Inbox item card. */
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

/** Read a click on an Inbox item card, if the action is ours. */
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

/** The card and thread that an Inbox item form answers. */
type SlackInboxItemFormTarget = z.output<typeof formTargetSchema>;

/** Render the answer form of an action item. */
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

/** Read the target of a submitted Inbox item form. */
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
