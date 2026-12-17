import { and, eq } from "drizzle-orm";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { createJuniorApi, type JuniorApiVariables } from "@/api";
import { threadDetailReportSchema } from "@/api/schema";
import { createAndEnqueueThread } from "@/threads/web-input";
import { juniorThreads, juniorDestinations } from "@/db/schema";
import {
  createThreadFixture,
  type ThreadFixture,
} from "../../../fixtures/thread";
import { slackApiOutbox } from "../../../fixtures/slack-api-outbox";
import {
  chatGetPermalinkOk,
  chatPostMessageOk,
  threadsInfoOk,
} from "../../../fixtures/slack/factories/api";
import { signedInViewer } from "../../../fixtures/user";
import { queueSlackApiResponse } from "../../../msw/handlers/slack-api";
import { useAppContext } from "../../../fixtures/app-context";
import { useAcceptingQueue } from "../../../fixtures/accepting-queue";
import { heldReply } from "../../../fixtures/ai-gateway";
import { createEngineFixture } from "../../../fixtures/engine";

const queueUrl = useAcceptingQueue();
const testApp = useAppContext(() => ({
  options: { queue: { apiUrl: queueUrl() } },
}));

const THREAD_TS = "1712345.0100";
const THREAD_URL = "https://example.slack.com/archives/C123/p17123450100";
const SLACK_DESTINATION = {
  platform: "slack",
  teamId: "T123",
  channelId: "C123",
} as const;

function viewerApp(fixture: ThreadFixture) {
  const app = new Hono<{ Variables: JuniorApiVariables }>();
  app.use("*", async (context, next) => {
    context.set("viewer", await signedInViewer(testApp(), fixture.actor.email));
    await next();
  });
  app.route(
    "/",
    createJuniorApi({
      app: testApp(),
      threadWorkQueue: fixture.queue,
    }),
  );
  return app;
}

function continueInSlack(
  app: ReturnType<typeof viewerApp>,
  threadId: string,
  locationId: string,
) {
  return app.request(
    `http://localhost/api/threads/${encodeURIComponent(threadId)}/continue-in-slack`,
    {
      body: JSON.stringify({ locationId }),
      headers: { "content-type": "application/json" },
      method: "POST",
    },
  );
}

async function readDetail(app: ReturnType<typeof viewerApp>, threadId: string) {
  const response = await app.request(
    `http://localhost/api/threads/${encodeURIComponent(threadId)}`,
  );
  return threadDetailReportSchema.parse(await response.json());
}

async function publicChannelLocationId(
  fixture: ThreadFixture,
): Promise<string> {
  await fixture.threadStore.recordDestinationVisibility({
    channelName: "proj-junior",
    destination: SLACK_DESTINATION,
    visibility: "public",
  });
  const [row] = await testApp()
    .sql.db()
    .select({ id: juniorDestinations.id })
    .from(juniorDestinations)
    .where(
      and(
        eq(juniorDestinations.provider, "slack"),
        eq(juniorDestinations.providerDestinationId, "C123"),
      ),
    );
  if (!row) throw new Error("Expected the channel Location");
  return row.id;
}

function queueSlackMove() {
  queueSlackApiResponse("conversations.info", {
    body: threadsInfoOk({
      channelId: "C123",
      isMember: false,
      name: "proj-junior",
    }),
  });
  queueSlackApiResponse("chat.postMessage", {
    body: chatPostMessageOk({ channel: "C123", ts: THREAD_TS }),
  });
  queueSlackApiResponse("chat.getPermalink", {
    body: chatGetPermalinkOk({ permalink: THREAD_URL }),
  });
}

describe("continue a dashboard conversation in Slack", () => {
  it("gives an earlier child the Slack Destination of its root", async () => {
    const fixture = await createThreadFixture(testApp());
    const { threadId } = await createAndEnqueueThread(
      testApp(),
      {
        actor: fixture.actor,
        idempotencyKey: "child-root",
        message: "Draft the rollout plan.",
      },
      fixture,
    );
    const childThreadId = `${threadId}:child`;
    await fixture.threadStore.createChild({
      childThreadId,
      kind: "task",
      parentThreadId: threadId,
    });
    const locationId = await publicChannelLocationId(fixture);

    queueSlackMove();
    const response = await continueInSlack(
      viewerApp(fixture),
      threadId,
      locationId,
    );
    expect(response.status).toBe(200);
    const rows = await testApp()
      .sql.db()
      .select({
        threadId: juniorThreads.threadId,
        destinationId: juniorThreads.destinationId,
        location: juniorThreads.location,
      })
      .from(juniorThreads)
      .where(eq(juniorThreads.rootThreadId, threadId));
    const place = {
      destinationId: locationId,
      location: expect.objectContaining({
        id: locationId,
        threadTs: THREAD_TS,
      }),
    };
    expect(rows).toEqual(
      expect.arrayContaining([
        { threadId, ...place },
        { threadId: childThreadId, ...place },
      ]),
    );
  });

  it("waits for a running Turn", async () => {
    const fixture = await createThreadFixture(testApp());
    const engine = await createEngineFixture({ engine: "core" });
    const held = heldReply("Done.");
    engine.model.reply(held.step);
    const threadId = await engine.webMessage({ text: "Start a long Turn." });
    await held.requested;
    const locationId = await publicChannelLocationId(fixture);

    await expect(
      engine.webRequest(
        `/api/threads/${encodeURIComponent(threadId)}/continue-in-slack`,
        {
          body: JSON.stringify({ locationId }),
          headers: { "content-type": "application/json" },
          method: "POST",
        },
      ),
    ).rejects.toThrow(/returned 409/);
    held.release();
    await engine.drain();

    expect(
      (await fixture.threadStore.get({ threadId }))?.location,
    ).toBeUndefined();
    expect(slackApiOutbox.messages()).toHaveLength(0);
  });

  it("keeps private dashboard conversations out of Slack", async () => {
    const fixture = await createThreadFixture(testApp());
    const { threadId } = await createAndEnqueueThread(
      testApp(),
      {
        actor: fixture.actor,
        idempotencyKey: "private-root",
        message: "Keep this between us.",
        visibility: "private",
      },
      fixture,
    );
    const locationId = await publicChannelLocationId(fixture);
    const app = viewerApp(fixture);
    expect(
      (await readDetail(app, threadId)).canContinueInSlack,
    ).toBeUndefined();

    const response = await continueInSlack(app, threadId, locationId);
    expect(response.status).toBe(409);
    expect(slackApiOutbox.messages()).toHaveLength(0);
  });
});
