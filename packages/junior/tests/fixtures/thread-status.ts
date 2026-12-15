/** Shared setup for the Conversation status and tree state tests. */
import { type AppContext } from "@/app/context";
import { createAskUserQuestionTool } from "@/inbox/tools/ask-user-question";
import { actorAs, ask } from "./questions";
import { eq, max } from "drizzle-orm";
import { Hono } from "hono";
import { expect } from "vitest";
import { createJuniorApi } from "@/api";
import type { JuniorApiEnv } from "@/api/route";
import { threadDetailReportSchema, threadFeedSchema } from "@/api/schema";
import {
  appendAndEnqueueWebMessage,
  createAndEnqueueThread,
} from "@/threads/web-input";
import { resolveViewerUser } from "@/chat/plugins/viewer";
import type { ThreadStore } from "@/threads/store";
import type { AgentRunner } from "@/chat/runtime/agent-runner";
import { createSlackSource } from "@sentry/junior-plugin-api";
import { createSlackInboxItemToolServices } from "@/chat/slack/inbox-item-tools";
import { createWatch } from "@/chat/events/store";
import { juniorThreadEvents } from "@/db/schema";
import { neverRunAgentRunner } from "./agent-runner";
import { webTestActor } from "./thread";
import {
  createThreadWorkHarness,
  createThreadWorkQueueTestAdapter,
} from "./thread-work";

export const SLACK_VIEWER = {
  email: webTestActor.email,
  slackUserId: "UALICE",
  teamId: "TSTATUS",
};

export const SLACK_DESTINATION = {
  platform: "slack" as const,
  channelId: "CSTATUS",
  teamId: "TSTATUS",
};

export const REQUEST = {
  question: "Ship the release now?",
  fields: [
    {
      id: "decision",
      kind: "choice" as const,
      label: "Decision",
      options: [{ label: "Ship" }, { label: "Wait" }],
    },
  ],
};

export const ACTION_ITEM = { questions: ask("Ship the release?") };

// Injected fault: the agent runner throws on each delivery, so the final
// attempt fails the Turn.
export const failingAgentRunner: AgentRunner = {
  run: async () => {
    throw new Error("model exploded");
  },
};

/** The newest Event seq of the Conversation. */
export async function lastSeq(
  app: AppContext,
  threadId: string,
): Promise<number> {
  const [row] = await app.sql
    .db()
    .select({ seq: max(juniorThreadEvents.seq) })
    .from(juniorThreadEvents)
    .where(eq(juniorThreadEvents.conversationId, threadId));
  return row?.seq ?? -1;
}

/** The dashboard API path of one Conversation detail. */
export function detailPath(threadId: string): string {
  return `/api/threads/${encodeURIComponent(threadId)}`;
}

/** Wire Conversation work and the dashboard API as the web test viewer. */
export async function createStatusFixture(
  appContext: AppContext,
  agentRunner = neverRunAgentRunner(),
) {
  const work = await createThreadWorkHarness(appContext, agentRunner);
  const viewer = await resolveViewerUser(appContext, webTestActor.email);
  if (!viewer) throw new Error("Expected the web test viewer");
  const actor = { ...webTestActor, userId: viewer.id };
  const app = new Hono<JuniorApiEnv>();
  app.use("*", async (context, next) => {
    context.set("viewer", viewer);
    await next();
  });
  app.route(
    "/",
    createJuniorApi({
      app: appContext,
      conversationWorkQueue: work.queue,
    }),
  );
  const threadStore = appContext.stores.conversations;
  const services = {
    conversationStore: threadStore,
    queue: work.queue,
    state: work.state,
  };
  const request = async (path: string, init?: RequestInit) =>
    await app.request(`http://localhost${path}`, init);
  const detail = async (threadId: string) => {
    const response = await request(detailPath(threadId));
    expect(response.status).toBe(200);
    return threadDetailReportSchema.parse(await response.json());
  };
  return {
    ...work,
    conversationStore: threadStore,
    /** Run queued work, with redeliveries, until the queue is empty. */
    drain: async () => {
      for (let i = 0; i < 12 && work.queue.hasQueuedMessages(); i += 1) {
        await work.process(work.queue.takeMessage());
      }
    },
    request,
    start: async (idempotencyKey: string) =>
      (
        await createAndEnqueueThread(
          appContext,
          { actor, idempotencyKey, message: "Check the release." },
          services,
        )
      ).threadId,
    send: async (threadId: string, idempotencyKey: string) =>
      await appendAndEnqueueWebMessage(
        appContext,
        {
          actor,
          conversationId: threadId,
          idempotencyKey,
          message: "Try again.",
        },
        services,
      ),
    detail,
    status: async (threadId: string) => (await detail(threadId)).status,
    tree: async (threadId: string) => {
      const response = await request(detailPath(threadId));
      expect(response.status).toBe(200);
      const { treeState, watching } = threadDetailReportSchema.parse(
        await response.json(),
      );
      return { treeState, watching };
    },
    feedTree: async (threadId: string) => {
      const response = await request("/api/threads");
      const row = threadFeedSchema
        .parse(await response.json())
        .threads.find((thread) => thread.threadId === threadId);
      return row && { treeState: row.treeState, watching: row.watching };
    },
    feedRow: async (threadId: string) => {
      const response = await request("/api/threads");
      return threadFeedSchema
        .parse(await response.json())
        .threads.find((thread) => thread.threadId === threadId);
    },
  };
}

/** Record an idle public Slack Conversation that the web test viewer is in. */
export async function recordSlackRoot(
  threadStore: ThreadStore,
  threadTs: string,
): Promise<string> {
  const threadId = `slack:CSTATUS:${threadTs}`;
  await threadStore.recordActivity({
    actor: { platform: "slack", ...SLACK_VIEWER },
    conversationId: threadId,
    destination: SLACK_DESTINATION,
    nowMs: Date.now(),
    sessionSource: createSlackSource({
      channelId: SLACK_DESTINATION.channelId,
      teamId: SLACK_DESTINATION.teamId,
      threadTs,
      visibility: "public",
    }),
    source: "slack",
    visibility: "public",
  });
  return threadId;
}

/** Record one assistant reply. */
export async function recordAnswer(
  app: AppContext,
  threadId: string,
  n: number,
  createdAtMs = Date.now(),
  source?: "slack",
): Promise<void> {
  await app.stores.events.append(threadId, [
    {
      data: {
        type: "message",
        messageId: `${threadId}:answer-${n}`,
        role: "assistant",
        text: "It shipped.",
        ...(source ? { meta: { source } } : undefined),
      },
      createdAtMs,
    },
  ]);
}

/** Ask one question as the agent of `conversationId` does. */
export async function addItem(
  app: AppContext,
  threadId: string,
  input: Record<string, unknown>,
): Promise<string> {
  const tool = createAskUserQuestionTool(
    {
      app: app,
      conversationId: threadId,
      // The web test person asks, so the question goes to them.
      resolveActorIdentity: actorAs(app, webTestActor.email),
      source: { kind: "scheduled_automation" },
    },
    createSlackInboxItemToolServices(app, createThreadWorkQueueTestAdapter),
  );
  const result = await (tool as any).execute(
    (tool as any).prepareArguments(input),
    {},
  );
  return result.item.id;
}

/** Start a Watch on a deployment for `conversationId`. */
export async function watchDeployment(app: AppContext, threadId: string) {
  return await createWatch(app, {
    conversationId: threadId,
    events: ["deployment.succeeded"],
    expiresAtMs: Date.now() + 3_600_000,
    identifier: "prj_junior:production",
    intent: "Report deploy results.",
    label: "Vercel deployment junior-prod",
    namespace: "vercel",
    resourceType: "deployment",
  });
}

/** The roll-up of a tree where nothing has happened yet. */
export const IDLE = { treeState: "idle", watching: false };
