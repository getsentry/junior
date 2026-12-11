/**
 * Setup data for tests that run the agent.
 *
 * Each kind of setup data has one insert function. It writes through the
 * product store function for that kind. Insert functions only write data:
 * they never run turns and they contain no assertions. Add one when a test
 * needs a new kind of setup data.
 */
import type { AppContext } from "@/app/context";
import { randomUUID } from "node:crypto";
import { onTestFinished } from "vitest";
import { createMemoryStore, type MemoryDb } from "@/chat/memory/store";
import { createSlackSource, type EventMatch } from "@sentry/junior-plugin-api";
import { createUserTokenStore } from "@/chat/capabilities/factory";
import { createSlackDestination } from "@/chat/destination";
import { createEventAutomation } from "@/automations/events/store";
import { createWatch } from "@/chat/events/store";
import {
  gitHubPullRequestCreateWatch,
  gitHubPullRequestSubscription,
} from "../../../junior-github/src/events/pull-request";
import type { AutomationTask } from "@/automations/task";
import type { EventAutomation } from "@/automations/events/types";
import { upsertIdentity, upsertLinkedIdentity } from "@/chat/identities/sql";
import { createPluginEmbedder } from "@/chat/plugins/model";
import { resolveViewerUserFromSql } from "@/chat/plugins/viewer";
import {
  insertInboxItem as insertStoredInboxItem,
  type InboxItemContent,
} from "@/inbox/store";
import { saveScheduledAutomation } from "@/automations/schedules/tasks";
import {
  SCHEDULED_AUTOMATION_SYSTEM_ACTOR,
  type ScheduledAutomation,
} from "@/automations/schedules/types";
import { createWorkspace, deleteWorkspace } from "@/workspaces/store";
import { juniorAutomationRuns } from "@/db/schema";
import { juniorArtifacts } from "@/db/schema/artifacts";
import { fixtureId } from "./ids";
import type { InboxItem, SlackAuthor } from "./inputs";
import { DEFAULT_SLACK_AUTHOR, SLACK_TEAM_ID, slackAuthorEmail } from "./slack";

/** A Slack channel that automations and mentions can target. */
export interface SlackChannel {
  channelId: string;
  platform: "slack";
  teamId: string;
}

/**
 * A fixed Monday that weekly setup automations start on. A date from the
 * clock would change the model requests each day.
 */
const FIXTURE_START_DATE = "2026-05-04";

/**
 * The Slack timestamp of the setup message that stored a memory or created an
 * automation.
 */
const FIXTURE_MESSAGE_TS = "1780000000.000100";

/**
 * The time of the last memory that `insertMemory()` stored. Each memory gets
 * a later time than the one before. Memory search orders equal matches by
 * time and then by random id, so memories that a loop stores in the same
 * millisecond would come back in another order on each run.
 */
let lastMemoryMs = 0;
const nextMemoryMs = () =>
  (lastMemoryMs = Math.max(Date.now(), lastMemoryMs + 1));

/** Return a new public Slack channel in the test workspace. */
export function slackChannel(): SlackChannel {
  const suffix = fixtureId("channel", 9).toUpperCase();
  const destination = createSlackDestination({
    channelId: `CEVALSET${suffix}`,
    teamId: SLACK_TEAM_ID,
  });
  if (destination?.platform !== "slack") {
    throw new Error("slackChannel() needs a Slack destination");
  }
  return { ...destination, platform: "slack" };
}

/** Return the direct message channel of a Slack person in the test workspace. */
export function slackDirectMessage(): SlackChannel {
  const suffix = fixtureId("direct-message", 9).toUpperCase();
  return {
    channelId: `DEVALDM${suffix}`,
    platform: "slack",
    teamId: SLACK_TEAM_ID,
  };
}

function resolveAuthor(author: SlackAuthor | undefined) {
  const userId = author?.userId ?? DEFAULT_SLACK_AUTHOR.userId;
  return {
    fullName: author?.fullName ?? DEFAULT_SLACK_AUTHOR.fullName,
    userId,
    userName: author?.userName ?? DEFAULT_SLACK_AUTHOR.userName,
  };
}

/** Store the Slack person as Junior's identity for them. */
async function insertSlackIdentity(
  app: AppContext,
  author: Required<SlackAuthor>,
) {
  return await upsertIdentity(app, app.sql, {
    displayName: author.fullName,
    email: slackAuthorEmail(author),
    emailVerified: true,
    handle: author.userName,
    kind: "user",
    provider: "slack",
    providerSubjectId: author.userId,
    providerTenantId: SLACK_TEAM_ID,
  });
}

/**
 * Link a GitHub account to a Slack person, as account linking does. Core
 * trusts an Event author by the account id that GitHub sends as
 * `sender.id`, never by login.
 */
export async function insertLinkedGitHubIdentity(
  app: AppContext,
  args: {
    author?: SlackAuthor;
    id: number;
    login: string;
  },
): Promise<void> {
  const slack = await insertSlackIdentity(app, resolveAuthor(args.author));
  if (!slack.userId) {
    throw new Error("Slack identity has no User to link");
  }
  await upsertLinkedIdentity(app, app.sql, slack.userId, {
    handle: args.login,
    kind: "user",
    provider: "github",
    providerSubjectId: String(args.id),
  });
}

/**
 * Store the Slack thread where a person created an automation. Like the live
 * Slack event of that thread, it records the channel as public. Automation
 * runs do not record channel visibility, so without it their Conversations in
 * the channel are private.
 */
async function insertCreationThread(
  app: AppContext,
  destination: SlackChannel,
): Promise<string> {
  const conversationId = `slack:${destination.channelId}:${FIXTURE_MESSAGE_TS}`;
  await app.stores.conversations.recordActivity({
    conversationId,
    destination,
    sessionSource: createSlackSource({
      channelId: destination.channelId,
      teamId: destination.teamId,
      threadTs: FIXTURE_MESSAGE_TS,
      visibility: "public",
    }),
    source: "slack",
    visibility: "public",
  });
  return conversationId;
}

/**
 * Store a scheduled automation that a Slack person created. It is weekly and
 * next runs in a week unless `due` or `once` says otherwise.
 */
export async function insertScheduledAutomation(
  app: AppContext,
  args: {
    createdBy?: SlackAuthor;
    credentialMode?: "creator" | "system";
    destination: SlackChannel;
    /** Make the automation due, so the next `heartbeat()` runs it. */
    due?: boolean;
    /** Run one time instead of every week. */
    once?: boolean;
    /**
     * Where a successful run sends its message. The default is `destination`.
     * An empty list stores no outcomes, so a successful run posts nothing.
     */
    sendTo?: SlackChannel[];
    /** An instruction, or the task of a skill run. */
    task: string | AutomationTask;
  },
): Promise<{ id: string }> {
  const author = resolveAuthor(args.createdBy);
  const identity = await insertSlackIdentity(app, author);
  const nowMs = Date.now();
  const id = `sched_${fixtureId("scheduled-automation", 20)}`;
  const automation: ScheduledAutomation = {
    id,
    conversationAccess: { audience: "channel", visibility: "public" },
    createdAtMs: nowMs - 60_000,
    createdBy: {
      fullName: author.fullName,
      slackUserId: author.userId,
      userName: author.userName,
    },
    creatorIdentityId: identity.id,
    credentialMode: args.credentialMode ?? "creator",
    destination: args.destination,
    executionActor: SCHEDULED_AUTOMATION_SYSTEM_ACTOR,
    nextRunAtMs: args.due ? nowMs : nowMs + 7 * 24 * 60 * 60 * 1000,
    outcomes: (args.sendTo ?? [args.destination]).map((destination) => ({
      action: "send_message",
      destination,
    })),
    schedule: args.once
      ? {
          description: "Once at 9:00 AM Pacific",
          kind: "one_off",
          timezone: "America/Los_Angeles",
        }
      : {
          description: "Every Monday at 9:00 AM Pacific",
          kind: "recurring",
          recurrence: {
            frequency: "weekly",
            interval: 1,
            startDate: FIXTURE_START_DATE,
            time: { hour: 9, minute: 0 },
            weekdays: [1],
          },
          timezone: "America/Los_Angeles",
        },
    status: "active",
    task:
      typeof args.task === "string"
        ? { kind: "instruction", instruction: args.task }
        : args.task,
    updatedAtMs: nowMs - 60_000,
  };
  await insertCreationThread(app, args.destination);
  await saveScheduledAutomation(app, app.sql.db(), automation);
  return { id };
}

/**
 * Store an event automation that a Slack person created. It posts its result
 * to `destination` when an event matches `trigger`.
 */
export async function insertEventAutomation(
  app: AppContext,
  args: {
    createdBy?: SlackAuthor;
    credentialMode?: "creator" | "system";
    destination: SlackChannel;
    task: string;
    trigger: EventAutomation["trigger"];
  },
): Promise<{ id: string }> {
  const author = resolveAuthor(args.createdBy);
  const identity = await insertSlackIdentity(app, author);
  const id = `evt_${fixtureId("event-automation", 20)}`;
  await insertCreationThread(app, args.destination);
  await createEventAutomation(app, app.sql.db(), {
    id,
    createdAtMs: Date.now() - 60_000,
    createdBy: {
      fullName: author.fullName,
      slackUserId: author.userId,
      userName: author.userName,
    },
    creatorIdentityId: identity.id,
    credentialMode: args.credentialMode ?? "system",
    destination: args.destination,
    destinationVisibility: "public",
    outcomes: [{ action: "send_message", destination: args.destination }],
    task: { kind: "instruction", instruction: args.task },
    trigger: args.trigger,
  });
  return { id };
}

/**
 * Store an open Inbox item that an earlier run added in a public thread of
 * `destination`. It is assigned to the Slack person `assignee`. With
 * `automationId`, later runs of that Automation can see and change it.
 */
export async function insertInboxItem(
  app: AppContext,
  args: {
    assignee?: SlackAuthor;
    automationId?: string;
    body: string;
    destination: SlackChannel;
    kind: InboxItemContent["kind"];
    request?: InboxItemContent["request"];
    subject: InboxItemContent["subject"];
    title: string;
  },
): Promise<{ id: string }> {
  const identity = await insertSlackIdentity(app, resolveAuthor(args.assignee));
  if (!identity.userId) {
    throw new Error("insertInboxItem() needs an assignee with a User");
  }
  const conversationId = await insertCreationThread(app, args.destination);
  // The item belongs to the Automation whose run owns its Conversation.
  if (args.automationId) {
    await app.sql
      .db()
      .insert(juniorAutomationRuns)
      .values({
        automationId: args.automationId,
        completedAtMs: Date.now() - 60_000,
        conversationId,
        id: fixtureId("automation-run", 20),
        status: "completed",
      });
  }
  const item = await insertStoredInboxItem(app, app.sql.db(), {
    owner: { id: conversationId, kind: "conversation" },
    assignedToEveryone: false,
    assigneeUserIds: [identity.userId],
    body: args.body,
    conversationIds: [conversationId],
    kind: args.kind,
    nowMs: Date.now() - 60_000,
    subject: args.subject,
    title: args.title,
    ...(args.request ? { request: args.request } : undefined),
  });
  if (!item) throw new Error(`Inbox item ${args.subject.id} is already open`);
  return { id: item.id };
}

/**
 * Store an open Inbox item that an earlier Turn of a web Conversation
 * added. It is assigned to the dashboard person `viewerEmail`.
 */
export async function insertWebInboxItem(
  app: AppContext,
  args: {
    conversationId: string;
    item: InboxItem;
    viewerEmail: string;
  },
): Promise<{ id: string }> {
  const user = await resolveViewerUserFromSql(
    app,
    app.sql.db(),
    args.viewerEmail,
  );
  if (!user) throw new Error(`No User for ${args.viewerEmail}`);
  const item = await insertStoredInboxItem(app, app.sql.db(), {
    owner: { id: args.conversationId, kind: "conversation" },
    assignedToEveryone: false,
    assigneeUserIds: [user.id],
    body: args.item.body,
    conversationIds: [args.conversationId],
    kind: args.item.request ? "action" : "notice",
    nowMs: Date.now() - 60_000,
    subject: { id: fixtureId("inbox-item", 20), kind: "question" },
    title: args.item.title,
    ...(args.item.request ? { request: args.item.request } : undefined),
  });
  if (!item) throw new Error(`Inbox item ${args.item.title} is already open`);
  return { id: item.id };
}

/**
 * Store a watch on a Conversation of the test. It lasts two weeks. A later
 * matching event, such as `conversation.continue(githubWebhook(...))`,
 * delivers to that Conversation.
 */
export async function insertWatch(
  app: AppContext,
  args: {
    conversation: { conversationId: string };
    events: string[];
    guidance?: Partial<Record<string, string>>;
    identifier: string;
    intent: string;
    label: string;
    match?: EventMatch;
    namespace?: string;
    quietEvents?: string[];
    resourceType: string;
  },
): Promise<{ id: string }> {
  const nowMs = Date.now();
  const watch = await createWatch(
    app,
    {
      conversationId: args.conversation.conversationId,
      events: args.events,
      expiresAtMs: nowMs + 14 * 24 * 60 * 60 * 1000,
      guidance: args.guidance,
      identifier: args.identifier,
      intent: args.intent,
      label: args.label,
      match: args.match,
      namespace: args.namespace ?? "github",
      quietEvents: args.quietEvents,
      resourceType: args.resourceType,
    },
    { nowMs },
  );
  return { id: watch.id };
}

/**
 * Add the Watch that the GitHub plugin adds after Junior opens a pull
 * request, with the default intent.
 */
export async function insertGitHubPullRequestWatch(
  app: AppContext,
  args: {
    conversation: { conversationId: string };
    draft: boolean;
    pullRequest: string;
  },
): Promise<void> {
  await insertWatch(app, {
    conversation: args.conversation,
    ...gitHubPullRequestCreateWatch(gitHubPullRequestSubscription(undefined)!, {
      draft: args.draft,
    }),
    identifier: args.pullRequest,
    label: `GitHub PR ${args.pullRequest}`,
    resourceType: "pull_request",
  });
}

/**
 * Store a memory that a Slack person asked for, as the memory plugin stores
 * it. The agent needs the memory plugin to recall it in later Conversations.
 */
export async function insertMemory(
  app: AppContext,
  args: {
    author?: SlackAuthor;
    content: string;
    kind?: "knowledge" | "preference" | "procedure";
    /** What the memory is about. Defaults to the person. */
    subjectType?: "conversation" | "user";
  },
): Promise<{ id: string }> {
  const author = resolveAuthor(args.author);
  const identity = await insertSlackIdentity(app, author);
  if (!identity.userId) {
    throw new Error(`The Slack person ${author.userId} has no User`);
  }
  const { channelId } = slackChannel();
  const messageTs = FIXTURE_MESSAGE_TS;
  const store = createMemoryStore(
    // Junior and the plugin type the same Drizzle client with separate schemas.
    // oxlint-disable-next-line anti-slop/no-chained-type-assertions
    app.sql.db() as unknown as MemoryDb,
    {
      actor: {
        platform: "slack",
        teamId: SLACK_TEAM_ID,
        userId: author.userId,
      },
      conversationId: `slack:${channelId}:${messageTs}`,
      source: createSlackSource({
        channelId,
        messageTs,
        teamId: SLACK_TEAM_ID,
        threadTs: messageTs,
        visibility: "public",
      }),
      userId: identity.userId,
    },
    {
      embedder: createPluginEmbedder(app.config, "memory"),
      now: nextMemoryMs,
    },
  );
  const input = {
    content: args.content,
    idempotencyKey: randomUUID(),
    kind: args.kind ?? "preference",
  };
  const { memory } =
    args.subjectType === "conversation"
      ? await store.createConversationMemory(input)
      : await store.createMemory(input);
  return { id: memory.id };
}

/**
 * Store the OAuth credential that a Slack person has for a plugin.
 * Credentials are in the state store, which tests share, so the credential is
 * removed when the test finishes.
 */
export async function insertCredential(
  app: AppContext,
  args: {
    accessToken: string;
    author?: SlackAuthor;
    /** Store an access token that is expired, so its next use refreshes it. */
    expired?: boolean;
    /** The plugin name, such as `sentry`. */
    provider: string;
    refreshToken: string;
    scope: string;
  },
): Promise<void> {
  const { userId } = resolveAuthor(args.author);
  const store = createUserTokenStore(app);
  await store.set(userId, args.provider, {
    accessToken: args.accessToken,
    expiresAt: args.expired ? Date.now() - 1 : Date.now() + 60 * 60 * 1000,
    refreshToken: args.refreshToken,
    scope: args.scope,
  });
  onTestFinished(() => store.delete(userId, args.provider));
}

/**
 * Create an install-wide Workspace recipe. Workspaces are install-wide, so
 * the recipe is deleted when the test finishes.
 */
export async function insertWorkspace(
  app: AppContext,
  args: {
    name: string;
    repos: Array<{ provider: "github"; repo: string }>;
  },
): Promise<void> {
  const workspace = await createWorkspace(app, args);
  onTestFinished(async () => {
    await deleteWorkspace(app, workspace.id);
  });
}

/**
 * Record an artifact with a fixed slug, as one made in an earlier
 * Conversation. The product only reserves random slugs, which would change
 * the model requests of each run, so this writes the row itself.
 */
export async function insertArtifact(
  app: AppContext,
  slug: string,
): Promise<void> {
  await app.sql
    .db()
    .insert(juniorArtifacts)
    .values({ createdAt: new Date(), slug });
}
