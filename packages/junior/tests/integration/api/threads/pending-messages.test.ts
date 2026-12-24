import { describe, expect, it } from "vitest";
import { Hono } from "hono";
import { createJuniorApi, type JuniorApiVariables } from "@/api";
import {
  threadDetailWithMailboxReportSchema,
  threadPendingMessagesReportSchema,
  type ThreadPendingMessagesReport,
} from "@/api/schema";
import {
  appendAndEnqueueWebMessage,
  createAndEnqueueThread,
} from "@/threads/actions/web-input";
import { juniorIdentities } from "@/db/schema";
import { and, eq, isNotNull } from "drizzle-orm";
import { createThreadFixture } from "../../../fixtures/thread";
import { testViewer } from "../../../fixtures/user";
import { signedInJuniorApi } from "../../../fixtures/viewer-api";
import { useAppContext } from "../../../fixtures/app-context";
import { useAcceptingQueue } from "../../../fixtures/accepting-queue";

const queueUrl = useAcceptingQueue();
const testApp = useAppContext(() => ({
  options: { queue: { apiUrl: queueUrl() } },
}));

describe("conversation pending messages API", () => {
  it("returns accepted web mailbox rows before history commit", async () => {
    const { actor, threadStore, state } = await createThreadFixture(testApp());
    const accepted = await createAndEnqueueThread(
      testApp(),
      {
        actor,
        idempotencyKey: "pending-web-1",
        message: "dashboard follow-up",
      },
      { threadStore, state },
    );
    const [author] = await testApp()
      .sql.db()
      .select({ id: juniorIdentities.id })
      .from(juniorIdentities)
      .where(
        and(
          eq(juniorIdentities.emailNormalized, actor.email.toLowerCase()),
          isNotNull(juniorIdentities.userId),
        ),
      )
      .limit(1);

    const app = await signedInJuniorApi(testApp(), "reader@example.com");
    const response = await app.request(
      `http://localhost/api/threads/${encodeURIComponent(accepted.threadId)}/queued-messages`,
    );
    expect(response.status).toBe(200);
    const report = threadPendingMessagesReportSchema.parse(
      await response.json(),
    ) satisfies ThreadPendingMessagesReport;

    expect(report.threadId).toBe(accepted.threadId);
    expect(report.messages).toEqual([
      {
        actorIdentity: {
          email: actor.email,
          ...(actor.fullName ? { fullName: actor.fullName } : undefined),
        },
        actorIdentityId: author!.id,
        createdAt: expect.any(String),
        delivery: "defer",
        inboundMessageId: accepted.messageId,
        messageId: accepted.messageId,
        receivedAt: expect.any(String),
        role: "user",
        source: "web",
        text: "dashboard follow-up",
      },
    ]);

    const detailResponse = await app.request(
      `http://localhost/api/threads/${encodeURIComponent(accepted.threadId)}?mailbox=true`,
    );
    expect(detailResponse.status).toBe(200);
    const detail = threadDetailWithMailboxReportSchema.parse(
      await detailResponse.json(),
    );
    expect(detail.threadId).toBe(accepted.threadId);
    expect(detail.mailbox.messages).toEqual(report.messages);
  });

  it("redacts mailbox content for non-participants on private conversations", async () => {
    const { actor, threadStore, state } = await createThreadFixture(testApp());
    const accepted = await createAndEnqueueThread(
      testApp(),
      {
        actor,
        idempotencyKey: "pending-private-1",
        message: "secret follow-up",
        visibility: "private",
      },
      { threadStore, state },
    );

    const app = new Hono<{ Variables: JuniorApiVariables }>();
    app.use("*", async (context, next) => {
      context.set("viewer", testViewer("stranger@example.com"));
      await next();
    });
    app.route("/", createJuniorApi({ app: testApp() }));

    const response = await app.request(
      `http://localhost/api/threads/${encodeURIComponent(accepted.threadId)}/queued-messages`,
    );
    expect(response.status).toBe(200);
    const report = threadPendingMessagesReportSchema.parse(
      await response.json(),
    );
    expect(report.messages).toEqual([
      {
        createdAt: expect.any(String),
        delivery: "defer",
        inboundMessageId: accepted.messageId,
        messageId: accepted.messageId,
        receivedAt: expect.any(String),
        redacted: true,
        role: "user",
        source: "web",
      },
    ]);

    const detailResponse = await app.request(
      `http://localhost/api/threads/${encodeURIComponent(accepted.threadId)}?mailbox=true`,
    );
    expect(detailResponse.status).toBe(200);
    const detail = threadDetailWithMailboxReportSchema.parse(
      await detailResponse.json(),
    );
    expect(detail.mailbox.messages).toEqual(report.messages);
  });

  it("returns 404 for unknown conversations", async () => {
    await createThreadFixture(testApp());
    const app = await signedInJuniorApi(testApp(), "reader@example.com");
    const response = await app.request(
      "http://localhost/api/threads/missing/queued-messages",
    );
    expect(response.status).toBe(404);
  });

  it("keeps append-only web continues visible in the mailbox snapshot", async () => {
    const { actor, threadStore, state } = await createThreadFixture(testApp());
    const created = await createAndEnqueueThread(
      testApp(),
      {
        actor,
        idempotencyKey: "pending-continue-root",
        message: "first",
      },
      { threadStore, state },
    );
    const continued = await appendAndEnqueueWebMessage(
      testApp(),
      {
        actor,
        threadId: created.threadId,
        idempotencyKey: "pending-continue-2",
        message: "second",
      },
      { threadStore, state },
    );

    const app = await signedInJuniorApi(testApp(), "reader@example.com");
    const response = await app.request(
      `http://localhost/api/threads/${encodeURIComponent(created.threadId)}/queued-messages`,
    );
    const report = threadPendingMessagesReportSchema.parse(
      await response.json(),
    );
    expect(report.messages.map((message) => message.messageId)).toEqual([
      created.messageId,
      continued.messageId,
    ]);
    expect(report.messages.map((message) => message.text)).toEqual([
      "first",
      "second",
    ]);
  });
});
