import { githubPlugin } from "@sentry/junior-github";
import { http, HttpResponse } from "msw";
import { beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { DEFAULT_EVENT_WAIT_MS } from "@/config/bot";
import { juniorIdentities, juniorUsers } from "@/db/schema";
import { messageTexts } from "../fixtures/ai-gateway";
import { useAppContext } from "../fixtures/app-context";
import { createEngineFixture } from "../fixtures/engine";
import {
  gitHubDelivery,
  stubGitHubAppEnv,
} from "../fixtures/github-pull-request";
import { seedLinkedPerson } from "../fixtures/slack-user";
import {
  usersInfoOk,
  usersLookupByEmailOk,
} from "../fixtures/slack/factories/api";
import { mswServer } from "../msw/server";

const testApp = useAppContext();
const THREAD_TS = "1712345.000200";
const REVIEWER = { id: 2002, login: "reviewer" };
const SLACK_REVIEWER = {
  userId: "U0REVIEWER",
  email: "reviewer@example.com",
  realName: "Robin Reviewer",
};

function commentDelivery(deliveryId: string, sender: typeof REVIEWER) {
  return gitHubDelivery(
    "issue_comment",
    {
      action: "created",
      issue: {
        number: 691,
        pull_request: {
          url: "https://api.github.com/repos/getsentry/junior/pulls/691",
        },
      },
      comment: {
        body: "please add regression coverage",
        id: 404,
        user: { login: sender.login },
      },
      sender: { ...sender, type: "User" },
    },
    deliveryId,
  );
}

function serveSlackReviewer() {
  mswServer.use(
    http.all("https://slack.com/api/users.info", async ({ request }) =>
      HttpResponse.json(
        usersInfoOk(
          `${request.url} ${await request.text()}`.includes(
            SLACK_REVIEWER.userId,
          )
            ? SLACK_REVIEWER
            : {},
        ),
      ),
    ),
    http.all("https://slack.com/api/users.lookupByEmail", async ({ request }) =>
      HttpResponse.json(
        `${request.url} ${await request.text()}`.includes(
          encodeURIComponent(SLACK_REVIEWER.email),
        )
          ? usersLookupByEmailOk(SLACK_REVIEWER)
          : { ok: false, error: "users_not_found" },
      ),
    ),
  );
}

function serveVerifiedEmails(
  reads: Array<{ databaseId: number; emails: string[] } | "unavailable">,
) {
  mswServer.use(
    http.post(
      "https://api.github.com/app/installations/456/access_tokens",
      () =>
        HttpResponse.json(
          {
            token: "ghs_test",
            expires_at: new Date(Date.now() + 3_600_000).toISOString(),
          },
          { status: 201 },
        ),
    ),
    http.post("https://api.github.com/graphql", async ({ request }) => {
      const { operationName } = (await request.json()) as {
        operationName: string;
      };
      if (operationName !== "VerifiedDomainEmails") {
        return HttpResponse.json({ data: null });
      }
      const read = reads.length > 1 ? reads.shift()! : reads[0]!;
      if (read === "unavailable") {
        return HttpResponse.json({ message: "Unavailable" }, { status: 503 });
      }
      return HttpResponse.json({
        data: {
          user: {
            databaseId: read.databaseId,
            organizationVerifiedDomainEmails: read.emails,
          },
        },
      });
    }),
  );
}

function serveReactions(): string[] {
  const reactions: string[] = [];
  mswServer.use(
    http.post(
      "https://api.github.com/repos/getsentry/junior/issues/comments/404/reactions",
      async ({ request }) => {
        const { content } = (await request.json()) as { content: string };
        reactions.push(content);
        return HttpResponse.json({ id: 1, content }, { status: 201 });
      },
    ),
  );
  return reactions;
}

async function watchingPullRequest() {
  const fixture = await createEngineFixture({
    allowedDomains: ["example.com"],
    plugins: [githubPlugin()],
  });
  fixture.model.reply("Watching.", "Added the coverage.");
  await fixture.mention({ text: "watch the PR", ts: THREAD_TS });
  await fixture.drain();
  await fixture.watch({
    threadId: fixture.threadId(THREAD_TS),
    events: ["pull_request.comment.created"],
    expiresAtMs: Date.now() + 3_600_000,
    identifier: "getsentry/junior#691",
    intent: "Handle review comments.",
    label: "GitHub PR getsentry/junior#691",
    namespace: "github",
    resourceType: "pull_request",
  });
  const comment = async (sender: typeof REVIEWER) => {
    const response = await fixture.request(
      "/api/webhooks/github",
      commentDelivery("delivery-comment", sender),
    );
    expect(response.status).toBe(202);
    await fixture.drain();
    await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
    await fixture.drain();
  };
  const lastPrompt = () =>
    messageTexts(fixture.model.agentPrompts().at(-1)!).join("\n");
  return { comment, fixture, lastPrompt };
}

async function linkedEmail(subjectId: number) {
  const [row] = await testApp()
    .sql.db()
    .select({ email: juniorUsers.primaryEmail })
    .from(juniorIdentities)
    .innerJoin(juniorUsers, eq(juniorUsers.id, juniorIdentities.userId))
    .where(
      and(
        eq(juniorIdentities.provider, "github"),
        eq(juniorIdentities.providerSubjectId, String(subjectId)),
      ),
    );
  return row?.email;
}

describe("GitHub Event authors", { timeout: 60_000 }, () => {
  beforeEach(() => {
    stubGitHubAppEnv();
    serveSlackReviewer();
  });

  it("recognizes an employee who never linked GitHub by the email that GitHub verified, also after a failed lookup", async () => {
    serveVerifiedEmails([
      "unavailable",
      {
        databaseId: REVIEWER.id,
        emails: ["robin@elsewhere.test", SLACK_REVIEWER.email],
      },
    ]);
    const { comment, lastPrompt } = await watchingPullRequest();

    await comment(REVIEWER);

    expect(lastPrompt()).toContain(
      `author_id="${SLACK_REVIEWER.userId}" author_name="Robin Reviewer"`,
    );
    expect(await linkedEmail(REVIEWER.id)).toBe(SLACK_REVIEWER.email);
  });

  it("recognizes an employee's second account without a second link", async () => {
    await seedLinkedPerson(testApp(), {
      email: SLACK_REVIEWER.email,
      linked: { handle: "robin", provider: "github", subjectId: "77" },
      slackUserId: SLACK_REVIEWER.userId,
    });
    serveVerifiedEmails([
      { databaseId: REVIEWER.id, emails: [SLACK_REVIEWER.email] },
    ]);
    const reactions = serveReactions();
    const { comment, lastPrompt } = await watchingPullRequest();

    await comment(REVIEWER);

    expect(reactions).toEqual(["eyes"]);
    expect(lastPrompt()).toContain(`author_id="${SLACK_REVIEWER.userId}"`);
    expect(await linkedEmail(REVIEWER.id)).toBeUndefined();
  });

  it("starts nothing and links nobody when the login now belongs to another account", async () => {
    serveVerifiedEmails([{ databaseId: 9, emails: [SLACK_REVIEWER.email] }]);
    const reactions = serveReactions();
    const { comment, fixture } = await watchingPullRequest();

    await comment(REVIEWER);

    expect(await linkedEmail(REVIEWER.id)).toBeUndefined();
    expect(fixture.model.agentPrompts()).toHaveLength(1);
    expect(reactions).toEqual([]);
  });
});
