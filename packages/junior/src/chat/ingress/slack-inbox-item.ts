import type { AppContext } from "@/app/context-types";
import type { SlackAdapter } from "@chat-adapter/slack";
import type { User } from "@sentry/junior-plugin-api";
import type { Message, StateAdapter } from "chat";
import { createSlackActor } from "@/chat/actor";
import { logException } from "@/chat/logging";
import { canAnswerInboxItem, isPluginInboxItem } from "@/inbox/access";
import {
  actOnInboxItem,
  readInboxItemForUser,
  InboxItemActionError,
  reviewItemChange,
  type InboxItemAction,
} from "@/inbox/actions";
import {
  deliverInboxItemChange,
  type InboxItemDelivery,
} from "@/inbox/changes";
import {
  renderInboxItemMessage,
  sendChildAnswer,
  inboxItemChangeRecord,
} from "@/inbox/messages";
import type { InboxItem } from "@/inbox/store";
import { parseSlackChannelId } from "@/chat/slack/ids";
import {
  openSlackModal,
  postSlackEphemeralMessage,
} from "@/chat/slack/outbound";
import {
  buildSlackInboxItemModal,
  parseSlackInboxItemFormTarget,
  type SlackInboxItemClick,
} from "@/chat/slack/inbox-item-card";
import { createInboxItemShow } from "@/chat/notifications/inbox-item-show";
import {
  resolveSlackInboxItemCardThreadId,
  syncInboxItemSlackCards,
} from "@/chat/slack/inbox-item-card-sync";
import {
  parseSlackMessageTs,
  slackMessageTsFromMs,
  type SlackMessageTs,
} from "@/chat/slack/timestamp";
import { parseSlackUserInputSubmission } from "@/chat/slack/user-input";
import type { ThreadWorkQueue } from "@/chat/task-execution/queue";
import {
  buttonUserInputField,
  type UserInputAnswer,
} from "@/inbox/user-input-request";
import { resolveSlackActingUser } from "./slack-acting-user";
import {
  buildSlackInteractionInput,
  type SlackInteractionInputFacts,
} from "./slack-interaction-input";
import type { SlackInteractivePayload } from "./slack-payload";
import { inboxItemQuestion } from "@/inbox/request";

export interface SlackInboxItemServices {
  adapter: SlackAdapter;
  botName: string;
  isAuthorAllowed: (userId: string) => Promise<boolean>;
  persistMessage: (
    message: Message,
    facts?: SlackInteractionInputFacts,
  ) => Promise<void>;
  queue: ThreadWorkQueue;
  state: StateAdapter;
}

interface CardTarget {
  channelId: string;
  messageTs: SlackMessageTs;
  threadTs: SlackMessageTs;
}

async function tellPerson(
  app: Pick<AppContext, "config">,
  target: CardTarget,
  userId: string,
  text: string,
): Promise<void> {
  await postSlackEphemeralMessage(app, {
    channelId: target.channelId,
    text,
    threadTs: target.threadTs,
    userId,
  });
}

function resolveActingUser(
  app: Pick<AppContext, "config" | "sql" | "state">,
  services: SlackInboxItemServices,
  payload: SlackInteractivePayload,
  target: CardTarget,
) {
  return resolveSlackActingUser(app, {
    botName: services.botName,
    isAuthorAllowed: services.isAuthorAllowed,
    payload,
    state: services.state,
    tell: (userId, text) => tellPerson(app, target, userId, text),
  });
}

async function refreshCards(
  app: Pick<AppContext, "config" | "plugins" | "sql" | "state" | "stores">,
  services: SlackInboxItemServices,
  user: User,
  itemId: string,
): Promise<InboxItem | undefined> {
  const item = await readInboxItemForUser(app, user, itemId).catch(
    () => undefined,
  );
  if (!item) return undefined;
  await syncInboxItemSlackCards(app, {
    getSlackAdapter: () => services.adapter,
    itemId: item.id,
  });
  return item;
}

async function act(
  app: Pick<
    AppContext,
    | "catalog"
    | "config"
    | "paths"
    | "plugins"
    | "queue"
    | "skillDiscovery"
    | "slackBotTeamIds"
    | "slackUsers"
    | "sql"
    | "state"
    | "stores"
  >,
  args: {
    action: InboxItemAction;
    answer?: (item: InboxItem) => UserInputAnswer;
    inputTs: SlackMessageTs;
    itemId: string;
    kindAction?: string;
    messageId: string;
    payload: SlackInteractivePayload;
    services: SlackInboxItemServices;
    target: CardTarget;
  },
): Promise<void> {
  const { services, target } = args;
  const actor = await resolveActingUser(app, services, args.payload, target);
  if (!actor) return;
  const threadId = await resolveSlackInboxItemCardThreadId(app, {
    channelId: target.channelId,
    teamId: actor.teamId,
    threadTs: target.threadTs,
  });
  const delivery: InboxItemDelivery = {
    queue: services.queue,
    show: createInboxItemShow(app, () => services.adapter),
  };
  let recordOnly = args.action === "dismiss";
  let item: InboxItem;
  try {
    const current = await readInboxItemForUser(app, actor.user, args.itemId);
    const pluginAnswer =
      (args.action === "submit" || args.action === "done") &&
      isPluginInboxItem(current);
    recordOnly ||= pluginAnswer;
    item = await actOnInboxItem(app, {
      action: args.action,
      ...(recordOnly ? undefined : { exceptConversationId: threadId }),
      firstCloseOnly: !pluginAnswer,
      delivery,
      id: current.id,
      user: actor.user,
      ...(args.answer ? { answer: args.answer(current) } : undefined),
      ...(args.kindAction ? { kindAction: args.kindAction } : undefined),
    });
  } catch (error) {
    if (!(error instanceof InboxItemActionError)) throw error;
    const refreshed = await refreshCards(
      app,
      services,
      actor.user,
      args.itemId,
    );
    if (
      error.code !== "conflict" ||
      !refreshed ||
      refreshed.status === "open"
    ) {
      await tellPerson(app, target, actor.slackUserId, error.message);
    }
    return;
  }
  if (recordOnly || !item.conversationIds.includes(threadId)) return;
  const change = reviewItemChange(args.action, actor.user);
  const text = renderInboxItemMessage(app, item, change);
  if (
    change.kind === "submitted" &&
    (await sendChildAnswer(app, {
      actor: createSlackActor(actor.teamId, actor.slackUserId, undefined),
      change,
      conversationId: threadId,
      item,
      nowMs: Date.now(),
      queue: services.queue,
      text,
    }))
  )
    return;
  try {
    await services.persistMessage(
      buildSlackInteractionInput({
        adapter: services.adapter,
        channelId: target.channelId,
        inputTs: args.inputTs,
        messageId: args.messageId,
        messageTs: target.messageTs,
        payload: args.payload,
        text,
        threadTs: target.threadTs,
        userId: actor.slackUserId,
      }),
      { reviewItemChange: inboxItemChangeRecord(item, change) },
    );
  } catch (error) {
    logException(error, "inbox_item.slack_input.persist.failed", {
      "app.inbox_item.id": item.id,
    });
    await deliverInboxItemChange(app, {
      change,
      delivery,
      item,
      nowMs: Date.now(),
    });
  }
}

function cardTarget(payload: SlackInteractivePayload): CardTarget {
  const channelId = parseSlackChannelId(payload.channel?.id);
  const messageTs = parseSlackMessageTs(payload.message?.ts);
  if (!channelId || !messageTs) {
    throw new Error("Slack inbox item payload is incomplete");
  }
  const threadTs = parseSlackMessageTs(payload.message?.thread_ts) ?? messageTs;
  return { channelId, messageTs, threadTs };
}

async function openAnswerForm(
  app: Pick<AppContext, "config" | "plugins" | "sql" | "state" | "stores">,
  args: {
    itemId: string;
    payload: SlackInteractivePayload;
    services: SlackInboxItemServices;
    target: CardTarget;
  },
): Promise<void> {
  const { target } = args;
  const triggerId = args.payload.trigger_id;
  if (!triggerId) {
    throw new Error("Slack inbox item form payload is missing a trigger id");
  }
  const actor = await resolveActingUser(
    app,
    args.services,
    args.payload,
    target,
  );
  if (!actor) return;
  let item: InboxItem;
  try {
    item = await readInboxItemForUser(app, actor.user, args.itemId);
  } catch (error) {
    if (!(error instanceof InboxItemActionError)) throw error;
    await tellPerson(app, target, actor.slackUserId, error.message);
    return;
  }
  if (!canAnswerInboxItem(app, item, actor.user.id)) {
    if (item.status === "open") {
      await tellPerson(
        app,
        target,
        actor.slackUserId,
        "Only an assignee can act on this item.",
      );
    }
    await refreshCards(app, args.services, actor.user, item.id);
    return;
  }
  const view = buildSlackInboxItemModal(item, {
    ...target,
    itemId: item.id,
  });
  if (!view) return;
  await openSlackModal(app, { triggerId, view });
}

export async function handleSlackInboxItemClick(
  app: Pick<
    AppContext,
    | "catalog"
    | "config"
    | "paths"
    | "plugins"
    | "queue"
    | "skillDiscovery"
    | "slackBotTeamIds"
    | "slackUsers"
    | "sql"
    | "state"
    | "stores"
  >,
  args: {
    action: NonNullable<SlackInteractivePayload["actions"]>[number];
    click: SlackInboxItemClick;
    payload: SlackInteractivePayload;
    services: SlackInboxItemServices;
  },
): Promise<void> {
  const { click, payload, services } = args;
  const target = cardTarget(payload);
  if (click.kind === "answer") {
    await openAnswerForm(app, {
      itemId: click.itemId,
      payload,
      services,
      target,
    });
    return;
  }
  const actionTs = parseSlackMessageTs(args.action.action_ts);
  if (!actionTs) {
    throw new Error("Slack inbox item click payload is incomplete");
  }
  const common = {
    inputTs: actionTs,
    itemId: click.itemId,
    messageId: `slack-inbox-item:${actionTs}`,
    payload,
    services,
    target,
  };
  if (click.kind === "dismiss") {
    await act(app, { ...common, action: "dismiss" });
    return;
  }
  if (click.kind === "action") {
    await act(app, { ...common, action: "done", kindAction: click.action });
    return;
  }
  await act(app, {
    ...common,
    action: "submit",
    answer: (item) => {
      const request = inboxItemQuestion(item.request);
      const field = request && buttonUserInputField(request);
      if (!field?.options.some((option) => option.label === click.label)) {
        throw new InboxItemActionError(
          "conflict",
          "This card changed. Use the updated card.",
        );
      }
      return { requestId: item.id, values: { [field.id]: [click.label] } };
    },
  });
}

export async function handleSlackInboxItemSubmission(
  app: Pick<
    AppContext,
    | "catalog"
    | "config"
    | "paths"
    | "plugins"
    | "queue"
    | "skillDiscovery"
    | "slackBotTeamIds"
    | "slackUsers"
    | "sql"
    | "state"
    | "stores"
  >,
  args: {
    payload: SlackInteractivePayload;
    services: SlackInboxItemServices;
  },
): Promise<void> {
  const view = args.payload.view;
  const formTarget = parseSlackInboxItemFormTarget(view?.private_metadata);
  const channelId = parseSlackChannelId(formTarget?.channelId);
  const messageTs = parseSlackMessageTs(formTarget?.messageTs);
  const threadTs = parseSlackMessageTs(formTarget?.threadTs);
  if (!view?.id || !formTarget || !channelId || !messageTs || !threadTs) {
    throw new Error("Slack inbox item form submission is incomplete");
  }
  await act(app, {
    action: "submit",
    answer: (item) => {
      const request = inboxItemQuestion(item.request);
      return request
        ? parseSlackUserInputSubmission({
            request,
            requestId: item.id,
            values: view.state?.values ?? {},
          })
        : { requestId: item.id, values: {} };
    },
    inputTs: slackMessageTsFromMs(Date.now()),
    itemId: formTarget.itemId,
    messageId: `slack-inbox-item:${view.id}`,
    payload: args.payload,
    services: args.services,
    target: { channelId, messageTs, threadTs },
  });
}
