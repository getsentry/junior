import { migrateGitHubPlugin } from "../fixtures/github-objects";
import type { AppContext } from "@/app/context";
import { createHmac, generateKeyPairSync } from "node:crypto";
import { githubPlugin } from "@sentry/junior-github";
import { and, desc, eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createJuniorApi } from "@/api";
import type { JuniorApiEnv } from "@/operations/route-env";
import { createApp, defineJuniorPlugins } from "@/app";
import { turnBehavior } from "@/threads/kind-behavior";
import { recordThreadParticipant } from "@/db/thread-participants";
import { patchConfig } from "../fixtures/config";
import { actOnInboxItem } from "@/inbox/actions";
import { getPluginTools } from "@/chat/plugin-hooks/tools";
import { readActorIdentity } from "@/chat/identities/viewer";
import type { InboxItemPayload } from "@/api/schema";
import {
  juniorThreadAnnotations,
  juniorThreads,
  juniorDestinations,
  juniorIdentities,
  juniorInboxItemAssignees,
  juniorInboxItems,
  juniorUsers,
} from "@/db/schema";
import {
  prepareSlackParentThread,
  slackDestination,
  slackSpawnInput,
  slackParentThreadId,
} from "../fixtures/child-agents";
import { seedThread } from "../fixtures/thread-retention";
import {
  REVIEWER,
  serveSlackReviewer,
  serveVerifiedEmails,
  SLACK_REVIEWER,
} from "../fixtures/github-verified-emails";
import { seedLinkedPerson } from "../fixtures/slack-user";
import { signedInViewer } from "../fixtures/user";
import { mswServer } from "../msw/server";
import { createTestApp } from "../fixtures/test-app";

const ISSUE_URL = "https://github.com/getsentry/junior/issues/4254";
const ISSUE_ID = 4254000;
const BOT = "sentry-junior[bot]";
const person = slackSpawnInput.actor;

let app: Awaited<ReturnType<typeof createApp>>["app"];
let appContext: AppContext;

async function sendGitHubWebhook(
  event: string,
  payload: Record<string, unknown>,
): Promise<void> {
  const body = JSON.stringify({
    installation: { id: 456 },
    repository: { full_name: "getsentry/junior", id: 2001 },
    sender: { login: "maintainer" },
    ...payload,
  });
  const response = await app.fetch(
    new Request("https://example.test/api/webhooks/github", {
      method: "POST",
      headers: {
        "x-github-delivery": `delivery-${event}-${Math.random()}`,
        "x-github-event": event,
        "x-hub-signature-256": `sha256=${createHmac("sha256", "test-secret")
          .update(body)
          .digest("hex")}`,
      },
      body,
    }),
  );
  expect(response.status).toBe(202);
}

async function createIssue(context: AppContext): Promise<string> {
  const created: string[] = [];
  await getPluginTools({
    app: context,
    actor: person,
    threadId: slackParentThreadId,
    destination: slackDestination,
    egress: {
      fetch: async ({ request }) => {
        created.push(((await request.json()) as { body: string }).body);
        return Response.json(
          { html_url: ISSUE_URL, id: ISSUE_ID, number: 4254 },
          { status: 201 },
        );
      },
    },
    resolveActorIdentity: async () => await readActorIdentity(context, person),
    source: { kind: "parent_message" },
    turnTools: turnBehavior({
      kind: "task",
      hasParent: true,
      personInput: false,
    }).tools,
    workspace: {} as never,
  })["github_createIssue"]!.execute!(
    {
      body: "Fix the flaky check.",
      repo: "getsentry/junior",
      title: "Fix the flaky check",
    },
    { toolCallId: "create-issue" },
  );
  return created[0]!;
}

function issueEvent(
  body: string,
  action: string,
  assignees: string[],
  extra: Record<string, unknown> = {},
) {
  return {
    action,
    issue: {
      assignees: assignees.map((login) => ({ login })),
      body,
      html_url: ISSUE_URL,
      id: ISSUE_ID,
      number: 4254,
      state: action === "closed" ? "closed" : "open",
      user: { login: BOT },
    },
    ...extra,
  };
}

async function issueItem(app: AppContext) {
  const [item] = await app.sql
    .db()
    .select({ id: juniorInboxItems.id, status: juniorInboxItems.status })
    .from(juniorInboxItems)
    .where(
      and(
        eq(juniorInboxItems.subjectKind, "github:issue"),
        eq(juniorInboxItems.subjectId, String(ISSUE_ID)),
      ),
    )
    .orderBy(desc(juniorInboxItems.createdAt))
    .limit(1);
  if (!item) return undefined;
  const people = await app.sql
    .db()
    .select({ email: juniorUsers.primaryEmail })
    .from(juniorInboxItemAssignees)
    .innerJoin(juniorUsers, eq(juniorUsers.id, juniorInboxItemAssignees.userId))
    .where(eq(juniorInboxItemAssignees.itemId, item.id));
  return {
    ...item,
    assignees: people.map((row) => row.email).sort(),
  };
}

async function apiAs(ctx: AppContext, email: string) {
  const viewer = await signedInViewer(ctx, email);
  const api = new Hono<JuniorApiEnv>();
  api.use("*", async (context, next) => {
    context.set("viewer", viewer);
    await next();
  });
  api.route("/", createJuniorApi({ app: ctx }));
  return api;
}

async function actAs(
  app: AppContext,
  email: string,
  itemId: string,
  action: "dismiss" | "take",
): Promise<number> {
  const response = await (
    await apiAs(app, email)
  ).request(`http://localhost/api/inbox-items/${itemId}/actions`, {
    body: JSON.stringify({ action }),
    headers: { "content-type": "application/json" },
    method: "POST",
  });
  return response.status;
}

async function dismissAs(
  app: AppContext,
  email: string,
  itemId: string,
): Promise<number> {
  return await actAs(app, email, itemId, "dismiss");
}

async function inboxOf(
  app: AppContext,
  email: string,
): Promise<InboxItemPayload[]> {
  const response = await (
    await apiAs(app, email)
  ).request("http://localhost/api/inbox-items?for=viewer");
  expect(response.status).toBe(200);
  return ((await response.json()) as { items: InboxItemPayload[] }).items;
}

async function makeThreadPrivate(app: AppContext): Promise<void> {
  await app.sql.db().update(juniorDestinations).set({ visibility: "private" });
  await app.sql.db().update(juniorThreads).set({ visibility: "private" });
}

describe("the Inbox item of an issue that Junior created", () => {
  beforeEach(async () => {
    vi.stubEnv("GITHUB_APP_ID", "123");
    vi.stubEnv("GITHUB_INSTALLATION_ID", "456");
    vi.stubEnv(
      "GITHUB_APP_PRIVATE_KEY",
      generateKeyPairSync("rsa", { modulusLength: 2048 })
        .privateKey.export({ type: "pkcs8", format: "pem" })
        .toString(),
    );
    vi.stubEnv(
      "GITHUB_APP_BOT_EMAIL",
      "264270552+sentry-junior[bot]@users.noreply.github.com",
    );
    vi.stubEnv("GITHUB_WEBHOOK_SECRET", "test-secret");
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
  });

  it("follows the GitHub assignees, and a dismiss removes only the person who dismissed it", async () => {
    ({ app, context: appContext } = await createTestApp({
      plugins: defineJuniorPlugins([githubPlugin()]),
    }));
    await seedLinkedPerson(appContext, {
      email: "pat@example.com",
      linked: { handle: "pat", provider: "github", subjectId: "2002" },
      slackUserId: person.userId,
    });
    await seedLinkedPerson(appContext, {
      email: "sam@example.com",
      linked: { handle: "sam", provider: "github", subjectId: "2003" },
      slackUserId: "U_SAM",
    });
    const { fixture } = await prepareSlackParentThread(appContext);
    const people = await appContext.sql
      .db()
      .select({ id: juniorIdentities.id })
      .from(juniorIdentities)
      .where(
        inArray(juniorIdentities.providerSubjectId, [person.userId, "U_SAM"]),
      );
    for (const identity of people) {
      await recordThreadParticipant(appContext.sql, {
        actorIdentityId: identity.id,
        atMs: Date.now(),
        threadId: slackParentThreadId,
      });
    }
    const configured = patchConfig(appContext, {
      dashboard: { baseURL: "https://junior.example.com" },
    });
    try {
      await migrateGitHubPlugin(fixture.sql);
      const unassigned: unknown[] = [];
      mswServer.use(
        http.delete(
          "https://api.github.com/repos/getsentry/junior/issues/4254/assignees",
          async ({ request }) => {
            unassigned.push(await request.json());
            return HttpResponse.json({ assignees: [] });
          },
        ),
      );

      const body = await createIssue(configured);
      await seedThread(configured.sql, {
        threadId: "slack:C999:1.0001",
        lastActivityAtMs: Date.now(),
      });
      await configured.sql
        .db()
        .insert(juniorThreadAnnotations)
        .values({
          annotation: { key: "getsentry/junior#4254", kind: "resource_link" },
          threadId: "slack:C999:1.0001",
          createdAt: new Date(0),
          key: "getsentry/junior#4254",
          kind: "resource_link",
          plugin: "github",
          subjectId: String(ISSUE_ID),
          subjectKind: "github:issue",
          updatedAt: new Date(0),
          url: ISSUE_URL,
        });
      await sendGitHubWebhook("issues", issueEvent(body, "opened", []));
      expect(await issueItem(configured)).toBeUndefined();

      await sendGitHubWebhook(
        "issues",
        issueEvent(body, "assigned", ["pat"], { assignee: { login: "pat" } }),
      );
      await sendGitHubWebhook(
        "issues",
        issueEvent(body, "assigned", ["pat", "sam", "nolink"], {
          assignee: { login: "sam" },
        }),
      );
      const item = await issueItem(configured);
      expect(item).toMatchObject({
        assignees: ["pat@example.com", "sam@example.com"],
        status: "open",
      });
      expect(
        (await inboxOf(configured, "pat@example.com")).find(
          (listed) => listed.id === item!.id,
        ),
      ).toMatchObject({
        canTake: false,
        title: "Assigned · Fix the flaky check",
      });
      expect(await actAs(configured, "pat@example.com", item!.id, "take")).toBe(
        400,
      );

      expect(await dismissAs(configured, "pat@example.com", item!.id)).toBe(
        200,
      );
      expect(unassigned).toEqual([]);
      expect(await issueItem(configured)).toMatchObject({
        assignees: ["sam@example.com"],
        status: "open",
      });

      await sendGitHubWebhook(
        "issues",
        issueEvent(body, "assigned", ["pat", "sam"], {
          assignee: { login: "pat" },
        }),
      );
      await sendGitHubWebhook(
        "issues",
        issueEvent(body, "unassigned", ["pat"], {
          assignee: { login: "sam" },
        }),
      );
      expect(await issueItem(configured)).toMatchObject({
        assignees: ["pat@example.com"],
        status: "open",
      });

      await sendGitHubWebhook("issues", issueEvent(body, "closed", ["pat"]));
      expect(await issueItem(configured)).toMatchObject({ status: "done" });

      await sendGitHubWebhook("issues", issueEvent(body, "reopened", ["pat"]));
      expect(await issueItem(configured)).toMatchObject({
        assignees: ["pat@example.com"],
        status: "open",
      });
      await sendGitHubWebhook(
        "issues",
        issueEvent(body, "assigned", ["pat", "sam"], {
          assignee: { login: "sam" },
        }),
      );
      const again = await issueItem(configured);
      expect(again).toMatchObject({
        assignees: ["pat@example.com", "sam@example.com"],
        status: "open",
      });
      expect(
        await Promise.all([
          dismissAs(configured, "pat@example.com", again!.id),
          dismissAs(configured, "sam@example.com", again!.id),
        ]),
      ).toEqual([200, 200]);
      expect(await issueItem(configured)).toMatchObject({
        status: "dismissed",
      });
      await sendGitHubWebhook(
        "issues",
        issueEvent(body, "unassigned", ["pat"], { assignee: { login: "sam" } }),
      );
      expect(await issueItem(configured)).toMatchObject({
        status: "dismissed",
      });

      await sendGitHubWebhook(
        "issues",
        issueEvent(body, "assigned", ["pat"], { assignee: { login: "pat" } }),
      );
      expect(await issueItem(configured)).toMatchObject({
        assignees: ["pat@example.com"],
        status: "open",
      });
      await sendGitHubWebhook("issues", issueEvent(body, "deleted", ["pat"]));
      expect(await issueItem(configured)).toMatchObject({ status: "done" });

      await configured.sql
        .db()
        .update(juniorThreadAnnotations)
        .set({
          annotation: {
            key: "getsentry/junior#4254",
            kind: "object",
            objectType: "task",
          },
          kind: "object",
        })
        .where(eq(juniorThreadAnnotations.threadId, "slack:C999:1.0001"));
      await sendGitHubWebhook(
        "issues",
        issueEvent(body, "assigned", ["pat"], { assignee: { login: "pat" } }),
      );
      expect(await issueItem(configured)).toMatchObject({ status: "done" });
    } finally {
      await fixture.close();
    }
  });
  it("asks an assignee who never linked GitHub, by the email that GitHub verified", async () => {
    serveSlackReviewer();
    serveVerifiedEmails([
      { databaseId: REVIEWER.id, emails: [SLACK_REVIEWER.email] },
    ]);
    ({ app, context: appContext } = await createTestApp({
      allowedDomains: ["example.com"],
      plugins: defineJuniorPlugins([githubPlugin()]),
    }));
    const { fixture } = await prepareSlackParentThread(appContext);
    await migrateGitHubPlugin(fixture.sql);
    const body = await createIssue(
      patchConfig(appContext, {
        dashboard: { baseURL: "https://junior.example.com" },
      }),
    );

    await sendGitHubWebhook(
      "issues",
      issueEvent(body, "assigned", [REVIEWER.login], {
        assignee: { login: REVIEWER.login },
      }),
    );

    expect(await issueItem(appContext)).toMatchObject({
      assignees: [SLACK_REVIEWER.email],
      status: "open",
    });
  });

  it("puts an assignee from outside a private Conversation on the item, without the Conversation", async () => {
    ({ app, context: appContext } = await createTestApp({
      plugins: defineJuniorPlugins([githubPlugin()]),
    }));
    await seedLinkedPerson(appContext, {
      email: "pat@example.com",
      linked: { handle: "pat", provider: "github", subjectId: "2002" },
      slackUserId: person.userId,
    });
    await seedLinkedPerson(appContext, {
      email: "out@example.com",
      linked: { handle: "out", provider: "github", subjectId: "2004" },
      slackUserId: "U_OUT",
    });
    const { fixture } = await prepareSlackParentThread(appContext);
    const [creator] = await appContext.sql
      .db()
      .select({ id: juniorIdentities.id })
      .from(juniorIdentities)
      .where(eq(juniorIdentities.providerSubjectId, person.userId));
    await recordThreadParticipant(appContext.sql, {
      actorIdentityId: creator!.id,
      atMs: Date.now(),
      threadId: slackParentThreadId,
    });
    await makeThreadPrivate(appContext);
    const configured = patchConfig(appContext, {
      dashboard: { baseURL: "https://junior.example.com" },
    });
    try {
      await migrateGitHubPlugin(fixture.sql);
      const unassigned: unknown[] = [];
      mswServer.use(
        http.delete(
          "https://api.github.com/repos/getsentry/junior/issues/4254/assignees",
          async ({ request }) => {
            unassigned.push(await request.json());
            return HttpResponse.json({ assignees: [] });
          },
        ),
      );
      const body = await createIssue(configured);

      await sendGitHubWebhook(
        "issues",
        issueEvent(body, "assigned", ["nolink"], {
          assignee: { login: "nolink" },
        }),
      );
      expect(await issueItem(configured)).toBeUndefined();

      await sendGitHubWebhook(
        "issues",
        issueEvent(body, "assigned", ["nolink", "out"], {
          assignee: { login: "out" },
        }),
      );
      const item = await issueItem(configured);
      expect(item).toMatchObject({
        assignees: ["out@example.com"],
        status: "open",
      });

      const [card] = (await inboxOf(configured, "out@example.com")).filter(
        (listed) => listed.id === item!.id,
      );
      expect(card).toMatchObject({
        canAct: true,
        threadIds: [],
        body: expect.stringContaining(ISSUE_URL),
        subject: {
          kind: "github:issue",
        },
      });
      expect(card).not.toHaveProperty("rootThreadId");
      expect(card).not.toHaveProperty("addedByLabel");

      await sendGitHubWebhook(
        "issues",
        issueEvent(body, "assigned", ["nolink", "out", "pat"], {
          assignee: { login: "pat" },
        }),
      );
      expect(await dismissAs(configured, "out@example.com", item!.id)).toBe(
        200,
      );
      expect(await issueItem(configured)).toMatchObject({
        assignees: ["pat@example.com"],
        status: "open",
      });

      await actOnInboxItem(configured, {
        action: "dismiss",
        delivery: {
          show: async () => {},
        },
        firstCloseOnly: true,
        id: item!.id,
        user: await signedInViewer(configured, "pat@example.com"),
      });
      expect(unassigned).toEqual([]);
      expect(await issueItem(configured)).toMatchObject({
        status: "dismissed",
      });
    } finally {
      await fixture.close();
    }
  });
});
