import { type AppContext } from "@/app/context";
import { createAskUserQuestionTool } from "@/inbox/tools/ask-user-question";
import { createUpdateInboxItemTool } from "@/inbox/tools/update";
import { type Identity, type User } from "@sentry/junior-plugin-api";
import { expect, vi } from "vitest";
import { patchConfig } from "../config";
import { handleSlackWebhook } from "@/chat/ingress/slack-webhook";
import { createSlackInboxItemToolServices } from "@/chat/slack/inbox-item-tools";
import { resetSlackApiMockState } from "../../msw/handlers/slack-api";
import {
  SLACK_SIGNING_SECRET,
  createSlackAdapterFixture,
} from "../thread-work";
import { createSlackWebhookTestClient } from "./webhook-client";
import { resetTestEnv } from "../stub-env";
export const THREAD = "slack:C123:1712345.0001";
export const CARD_TS = "1700000000.100";

export const SHIP_QUESTION = {
  question: "Ship release 1.2.3?",
  header: "Decision",
  options: [
    { label: "Ship it (Recommended)", description: "The checks passed." },
    { label: "Hold", description: "Wait for the next train." },
  ],
};

export async function slackThread(
  app: AppContext,
  threadId: string,
  visibility: "public" | "private",
): Promise<void> {
  const [, channelId, threadTs] = threadId.split(":");
  await app.stores.threads.recordActivity({
    actor: {
      email: "ana@example.com",
      platform: "slack",
      slackUserId: "U123",
      teamId: "T123",
    },
    threadId,
    destination: {
      channelId: channelId!,
      platform: "slack",
      teamId: "T123",
      threadTs: threadTs!,
    },
    nowMs: 1,
    source: "slack",
    visibility,
  });
}

function actorIdentity(user: User | undefined) {
  return user
    ? { identity: { id: `identity:${user.id}` } as Identity, user }
    : { identity: { id: "identity:slack:UNOUSER" } as Identity };
}

export async function addItem(
  app: AppContext,
  user: User | undefined,
  { thread_ids, ...input }: Record<string, unknown>,
  threadId = THREAD,
) {
  const tool = createAskUserQuestionTool(
    {
      app: app,
      threadId,
      resolveActorIdentity: async () => actorIdentity(user),
      source: { kind: "slack" } as any,
    },
    createSlackInboxItemToolServices(app),
  );
  const added = (await (tool as any).execute(
    (tool as any).prepareArguments(input),
    {},
  )) as {
    item: { assignees: string[]; id: string; subject: { id: string } };
  };
  if (thread_ids) {
    await updateItem(app, user, { id: added.item.id, thread_ids }, threadId);
  }
  return added;
}

async function updateItem(
  app: AppContext,
  user: User | undefined,
  input: Record<string, unknown>,
  threadId = THREAD,
) {
  const tool = createUpdateInboxItemTool(
    {
      app: app,
      threadId,
      resolveActorIdentity: async () => actorIdentity(user),
      source: { kind: "slack" } as any,
    },
    createSlackInboxItemToolServices(app),
  );
  return (await (tool as any).execute(input, {})) as {
    item: { assignees: string[]; thread_ids: string[]; id: string };
  };
}

export function blocksOf(
  call: { params: Record<string, unknown> } | undefined,
) {
  const blocks = call?.params["blocks"];
  return (typeof blocks === "string" ? JSON.parse(blocks) : blocks) as Array<{
    elements?: Array<{
      action_id?: string;
      style?: string;
      text?: unknown;
      url?: string;
      value?: string;
    }>;
    text?: string;
    type: string;
  }>;
}

export function buttonValue(
  call: { params: Record<string, unknown> } | undefined,
  actionId: string,
): string {
  const value = blocksOf(call)
    .flatMap((block) => block.elements ?? [])
    .find((element) => element.action_id === actionId)?.value;
  if (!value) throw new Error(`no button ${actionId}`);
  return value;
}

export function setUpInboxItemCards(): void {
  resetTestEnv({ SLACK_BOT_TOKEN: "xoxb-test-token" });
  resetSlackApiMockState();
}

export function tearDownInboxItemCards(): void {
  vi.unstubAllEnvs();
  resetSlackApiMockState();
}

export function inboxItemCardHarness(
  base: AppContext,
  options: { allowedDomains?: string[]; allowedEmails?: string[] } = {},
) {
  const appContext = patchConfig(base, {
    trust: {
      allowedBotUserIds: [],
      allowedDomains: options.allowedDomains ?? [],
      allowedEmails: options.allowedEmails,
    },
  });
  const state = appContext.state;
  const slackAdapter = createSlackAdapterFixture();
  const client = createSlackWebhookTestClient({
    signingSecret: SLACK_SIGNING_SECRET,
  });
  async function interact(payload: Record<string, unknown>) {
    const waitUntil = client.waitUntil();
    const response = await handleSlackWebhook({
      request: client.form(
        new URLSearchParams({ payload: JSON.stringify(payload) }),
      ),
      waitUntil: waitUntil.fn,
      services: {
        app: appContext,
        getSlackAdapter: () => slackAdapter,
        state,
      },
    });
    expect(response.status).toBe(200);
    await waitUntil.flush();
  }
  const click = (args: {
    actionId: string;
    actionTs: string;
    itemId: string;
    userId: string;
    value?: string;
  }) =>
    interact({
      type: "block_actions",
      team: { id: "T123" },
      trigger_id: "trigger-1",
      user: { id: args.userId, team_id: "T123" },
      channel: { id: "C123" },
      message: { ts: CARD_TS, thread_ts: "1712345.0001" },
      actions: [
        {
          action_id: args.actionId,
          action_ts: args.actionTs,
          type: "button",
          value: args.value ?? args.itemId,
        },
      ],
    });
  return { click, interact };
}
