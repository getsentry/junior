import path from "node:path";
import { and, eq, inArray } from "drizzle-orm";
import { http } from "msw";
import { describe, expect, it } from "vitest";
import { stopConversation } from "@/conversations/stop";
import { getMcpAuthSession } from "@/chat/mcp/auth-store";
import {
  getPersistedConversationState,
  persistConversationRuntimeState,
} from "@/chat/runtime/conversation-state";
import { coerceConversationState } from "@/chat/state/conversation";
import { juniorConversationEvents } from "@/db/schema";
import { createModelAgentRunnerForRun } from "../../fixtures/agent-runner";
import {
  createConversationWorkSlackHarness,
  SLACK_BOT_USER_ID,
  type ConversationWorkSlackHarness,
} from "../../fixtures/conversation-work";
import {
  approveMcpAuthorizationLink,
  runMcpOauthCallbackRoute,
} from "../../fixtures/mcp-oauth-callback-harness";
import { createModelStream } from "../../fixtures/model-stream";
import { useAppContext } from "../../fixtures/app-context";
import { slackApiOutbox } from "../../fixtures/slack-api-outbox";
import {
  EVAL_MCP_AUTH_ORIGIN,
  EVAL_MCP_AUTH_PROVIDER,
  issueNoEvalMcpRefreshTokens,
  requireEvalMcpWriteScope,
  revokeEvalMcpGrant,
} from "../../msw/handlers/eval-mcp-auth";
import { mswServer } from "../../msw/server";

const EVAL_AUTH_PLUGIN_ROOT = path.resolve(
  import.meta.dirname,
  "../../fixtures/plugins/eval-auth",
);
const ANSWER = "The budget is ready.";

const testApp = useAppContext({
  env: { JUNIOR_BASE_URL: "https://junior.example.com" },
  paths: { pluginRoots: [EVAL_AUTH_PLUGIN_ROOT] },
});

/**
 * The person asks in a thread. Each agent run connects Eval Auth, then
 * answers. `requests` gets the messages of each model request as JSON.
 */
async function askForBudget(
  thread: {
    user: string;
    ts: string;
  },
  requests: string[] = [],
): Promise<ConversationWorkSlackHarness> {
  const harness = await createConversationWorkSlackHarness(testApp(), {
    agentRunner: createModelAgentRunnerForRun(testApp(), () => {
      const stream = createModelStream([
        {
          type: "toolCall",
          name: "searchMcpTools",
          arguments: {
            provider: EVAL_MCP_AUTH_PROVIDER,
            query: "budget",
            intent: "look up the budget",
          },
        },
        { type: "text", text: ANSWER },
      ]);
      return (model, context, options) => {
        requests.push(JSON.stringify(context.messages));
        return stream(model, context, options);
      };
    }),
  });
  await harness.send({
    ...thread,
    text: `<@${SLACK_BOT_USER_ID}> look up the budget`,
  });
  await harness.drain();
  return harness;
}

async function approve(harness: ConversationWorkSlackHarness, link: string) {
  await approveMcpAuthorizationLink(testApp(), {
    link,
    provider: EVAL_MCP_AUTH_PROVIDER,
    conversationWorkQueue: harness.wakes,
  });
}

/**
 * The provider rejected the first sign-in, so Junior sends a new link instead
 * of answering. After the person approves it, the thread gets the answer.
 * Returns the new link.
 */
async function expectNewLinkThenAnswer(
  harness: ConversationWorkSlackHarness,
  user: string,
): Promise<string> {
  const links = slackApiOutbox.authorizationLinks(user);
  expect({
    links: links.length,
    answered: harness.replies().includes(ANSWER),
  }).toEqual({ links: 2, answered: false });
  expect(links[1]).not.toBe(links[0]);

  await approve(harness, links[1]!);
  await harness.drain();
  expect(slackApiOutbox.authorizationLinks(user)).toHaveLength(2);
  // One sign-in prompt for each link, then the answer. No error reply.
  expect(harness.replies()).toEqual([
    expect.any(String),
    expect.any(String),
    ANSWER,
  ]);
  return links[1]!;
}

describe("Slack MCP authorization", () => {
  it("sends a new link when the provider revokes the grant after sign-in", async () => {
    const user = "UREVOKED";
    const threadTs = "1712345.2001";
    const harness = await askForBudget({ user, ts: threadTs });
    const [firstLink] = slackApiOutbox.authorizationLinks(user);

    await approve(harness, firstLink!);
    // Injected fault: the provider revokes the grant before the Turn resumes.
    revokeEvalMcpGrant();
    await harness.drain();

    await expectNewLinkThenAnswer(harness, user);
    // The callback's completion event pairs with the Turn's request event.
    const events = await testApp()
      .sql.db()
      .select({
        type: juniorConversationEvents.type,
        payload: juniorConversationEvents.payload,
      })
      .from(juniorConversationEvents)
      .where(
        and(
          eq(juniorConversationEvents.conversationId, `slack:C123:${threadTs}`),
          inArray(juniorConversationEvents.type, [
            "authorization_requested",
            "authorization_completed",
          ]),
        ),
      )
      .orderBy(juniorConversationEvents.seq);
    const ids = events.map((event) => [
      event.type,
      event.payload["authorizationId"],
    ]);
    const requestedId = ids[0]?.[1];
    expect(requestedId).toEqual(expect.any(String));
    expect(ids).toEqual([
      ["authorization_requested", requestedId],
      ["authorization_completed", requestedId],
    ]);
  });

  it("sends a new link that asks for the scope the provider requires", async () => {
    const user = "USTEPUP";
    // Injected fault: the MCP server needs a scope the first sign-in lacks.
    requireEvalMcpWriteScope();
    // Injected fault: Junior cannot refresh, so it must ask again.
    issueNoEvalMcpRefreshTokens();
    const harness = await askForBudget({ user, ts: "1712345.3001" });
    const [firstLink] = slackApiOutbox.authorizationLinks(user);

    await approve(harness, firstLink!);
    await harness.drain();

    const newLink = await expectNewLinkThenAnswer(harness, user);
    expect(new URL(newLink).searchParams.get("scope")?.split(" ")).toContain(
      "mcp:write",
    );
  });

  it("expires the callback of a sign-in that a newer one replaced", async () => {
    const user = "USUPERSEDED";
    const conversationId = "slack:C123:1712345.6001";
    const harness = await askForBudget({ user, ts: "1712345.6001" });
    const [link] = slackApiOutbox.authorizationLinks(user);
    // A newer sign-in replaces this one while the provider issues its token.
    // The resolver returns nothing, so the provider still answers.
    mswServer.use(
      http.post(`${EVAL_MCP_AUTH_ORIGIN}/oauth/token`, async () => {
        const conversation = coerceConversationState(
          await getPersistedConversationState(testApp(), conversationId),
        );
        const pendingAuth = conversation.processing.pendingAuth;
        if (pendingAuth?.kind !== "mcp") {
          throw new Error("The MCP sign-in is not pending");
        }
        conversation.processing.pendingAuth = {
          ...pendingAuth,
          authSessionId: "newer-state",
        };
        await persistConversationRuntimeState(testApp(), conversationId, {
          conversation,
        });
      }),
    );

    const approval = await fetch(link!, { redirect: "manual" });
    const callback = new URL(approval.headers.get("location")!).searchParams;
    const state = callback.get("state")!;
    const response = await runMcpOauthCallbackRoute(testApp(), {
      provider: EVAL_MCP_AUTH_PROVIDER,
      state,
      code: callback.get("code")!,
      conversationWorkQueue: harness.wakes,
    });

    expect(response.status).toBe(400);
    await expect(getMcpAuthSession(testApp(), state)).resolves.toBeUndefined();
  });

  it("adds the new request when sign-in comes before the prompt", async () => {
    const user = "UREAUTH";
    const threadTs = "1712345.5001";
    const requests: string[] = [];
    const harness = await askForBudget({ user, ts: threadTs }, requests);
    await approve(harness, slackApiOutbox.authorizationLinks(user)[0]!);
    await harness.drain();
    const firstTurnRequests = requests.length;

    // Injected fault: the provider revokes the grant. The next Turn connects
    // the provider before its prompt, so it asks for sign-in first.
    revokeEvalMcpGrant();
    await harness.send({
      user,
      threadTs,
      ts: "1712345.5002",
      text: `<@${SLACK_BOT_USER_ID}> look up the budget again`,
    });
    await harness.drain();
    const pausedBeforePrompt = requests.length === firstTurnRequests;
    await approve(harness, slackApiOutbox.authorizationLinks(user)[1]!);
    await harness.drain();

    // The resumed Turn sends the new request, not only the earlier history.
    expect({
      pausedBeforePrompt,
      newRequest: requests[firstTurnRequests]?.includes(
        "look up the budget again",
      ),
    }).toEqual({ pausedBeforePrompt: true, newRequest: true });
  });

  it.each([
    {
      name: "the `stop` keyword",
      stop: async (harness: ConversationWorkSlackHarness, threadTs: string) =>
        await harness.send({
          threadTs,
          ts: "1712345.4101",
          text: `<@${SLACK_BOT_USER_ID}> stop`,
        }),
    },
    {
      name: "Slack's native stop button",
      stop: async (harness: ConversationWorkSlackHarness, threadTs: string) =>
        await harness.sendSessionStop({ eventTs: "1712345.4101", threadTs }),
    },
    {
      name: "a dashboard stop",
      stop: async (harness: ConversationWorkSlackHarness, threadTs: string) =>
        await stopConversation(testApp(), {
          conversationId: `slack:C123:${threadTs}`,
          queue: harness.wakes,
          state: harness.state,
        }),
    },
  ])(
    "drops a request that waits for sign-in when the person stops it with $name",
    async ({ stop }) => {
      const user = "USTOP";
      const threadTs = "1712345.4001";
      const harness = await askForBudget({ user, ts: threadTs });
      const [link] = slackApiOutbox.authorizationLinks(user);

      await stop(harness, threadTs);
      await harness.drain();
      // A sign-in after the stop saves the credential but does not resume
      // the stopped request.
      await approve(harness, link!);
      await harness.drain();
      expect(harness.replies()).not.toContain(ANSWER);

      // A later request uses the saved credential without a new link.
      await harness.send({
        user,
        ts: "1712345.4201",
        text: `<@${SLACK_BOT_USER_ID}> look up the budget`,
      });
      await harness.drain();
      expect({
        answered: harness.replies().includes(ANSWER),
        links: slackApiOutbox.authorizationLinks(user).length,
      }).toEqual({ answered: true, links: 1 });
    },
  );
});
