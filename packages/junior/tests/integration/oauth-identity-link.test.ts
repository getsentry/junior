import { eq } from "drizzle-orm";
import { getAppContext } from "@/app/context";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createConversationId,
  recordWebConversationActivity,
  webActorFromUser,
} from "@/chat/conversations/web-input";
import { closeDb, getConversationEventStore } from "@/chat/db";
import { readActorIdentity, resolveViewerUser } from "@/chat/plugins/viewer";
import { getStateAdapter } from "@/chat/state/adapter";
import {
  juniorConversationEvents,
  juniorConversations,
  juniorIdentities,
} from "@/db/schema";
import { GET as handleOAuthCallback } from "@/handlers/oauth-callback";
import { createEvalOAuthAccountApp } from "../fixtures/eval-oauth-account";
import { testWaitUntil } from "../fixtures/oauth-callback-after-harness";
import { usersInfoOk } from "../fixtures/slack/factories/api";
import {
  queueSlackApiResponse,
  resetSlackApiMockState,
} from "../msw/handlers/slack-api";
import { resetTestEnv } from "../fixtures/stub-env";

describe("oauth identity link", () => {
  beforeEach(() => {
    resetSlackApiMockState();
    resetTestEnv({
      EVAL_OAUTH_CLIENT_ID: "eval-oauth-client",
      EVAL_OAUTH_CLIENT_SECRET: "eval-oauth-secret",
      JUNIOR_BASE_URL: "https://junior.example.com",
    });
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await closeDb();
  });

  it("links a Slack connection through a provider-verified email when Slack has no email", async () => {
    await createEvalOAuthAccountApp({
      id: "eval-account-1",
      verifiedEmails: ["personal@example.net", "person@example.com"],
    });
    const person = await resolveViewerUser(
      getAppContext(),
      "person@example.com",
    );
    queueSlackApiResponse("users.info", {
      body: usersInfoOk({ userId: "U0TEST", email: "" }),
    });
    await getStateAdapter().set("oauth-state:eval-oauth-email-link", {
      actor: { platform: "slack", teamId: "T0TEST", userId: "U0TEST" },
      provider: "eval-oauth",
      userId: "U0TEST",
    });

    const response = await handleOAuthCallback(
      getAppContext(),
      new Request(
        "https://junior.example.com/api/oauth/callback/eval-oauth?state=eval-oauth-email-link&code=eval-oauth-code",
      ),
      "eval-oauth",
      testWaitUntil,
      {
        botName: getAppContext().config.bot.userName,
        catalog: getAppContext().catalog,
      },
    );

    expect(response.status).toBe(200);
    const identities = await getAppContext()
      .sql.db()
      .select({
        email: juniorIdentities.email,
        provider: juniorIdentities.provider,
        userId: juniorIdentities.userId,
      })
      .from(juniorIdentities);
    expect(identities).toEqual(
      expect.arrayContaining([
        {
          email: "person@example.com",
          provider: "eval-oauth",
          userId: person?.id,
        },
        { email: null, provider: "slack", userId: null },
      ]),
    );
  });

  it("links a web connection to the identity that the viewer and message events use", async () => {
    await createEvalOAuthAccountApp({ id: "eval-account-web" });
    const actor = webActorFromUser({
      displayName: "Web Person",
      email: "Web.Person@Example.com",
      id: "web-person",
    });
    await getStateAdapter().set("oauth-state:eval-oauth-web-link", {
      actor,
      provider: "eval-oauth",
      userId: actor.userId,
    });

    const response = await handleOAuthCallback(
      getAppContext(),
      new Request(
        "https://junior.example.com/api/oauth/callback/eval-oauth?state=eval-oauth-web-link&code=eval-oauth-code",
      ),
      "eval-oauth",
      testWaitUntil,
      {
        botName: getAppContext().config.bot.userName,
        catalog: getAppContext().catalog,
      },
    );

    expect(response.status).toBe(200);
    const viewer = await readActorIdentity(getAppContext(), actor);
    expect(viewer).toMatchObject({
      identity: {
        provider: "junior",
        providerSubjectId: "web.person@example.com",
      },
      user: { email: "web.person@example.com" },
    });
    const [linked] = await getAppContext()
      .sql.db()
      .select({ userId: juniorIdentities.userId })
      .from(juniorIdentities)
      .where(eq(juniorIdentities.provider, "eval-oauth"));
    expect(linked?.userId).toBe(viewer?.user?.id);

    const conversationId = createConversationId({
      actorEmail: actor.email!,
      idempotencyKey: "web-identity-link",
    });
    await recordWebConversationActivity({
      actor,
      conversationId,
      nowMs: Date.parse("2026-08-21T12:00:00.000Z"),
    });
    await getConversationEventStore().append(conversationId, [
      {
        createdAtMs: Date.parse("2026-08-21T12:00:01.000Z"),
        data: {
          messageId: "web-identity-link-message",
          meta: {
            author: {
              email: actor.email,
              isBot: false,
              userId: actor.userId,
            },
          },
          role: "user",
          text: "hello from the dashboard",
          type: "message",
        },
        idempotencyKey: "message:web-identity-link-message",
      },
    ]);
    const [conversation] = await getAppContext()
      .sql.db()
      .select({ actorIdentityId: juniorConversations.actorIdentityId })
      .from(juniorConversations)
      .where(eq(juniorConversations.conversationId, conversationId));
    const [event] = await getAppContext()
      .sql.db()
      .select({ actorIdentityId: juniorConversationEvents.actorIdentityId })
      .from(juniorConversationEvents)
      .where(eq(juniorConversationEvents.conversationId, conversationId));
    expect(conversation?.actorIdentityId).toBe(viewer?.identity.id);
    expect(event?.actorIdentityId).toBe(viewer?.identity.id);
  });

  it("does not link a plugin OAuth account as a native Google identity", async () => {
    await createEvalOAuthAccountApp(
      { id: "google-sub-1", verifiedEmails: ["person@example.com"] },
      "google",
    );
    await resolveViewerUser(getAppContext(), "person@example.com");
    queueSlackApiResponse("users.info", {
      body: usersInfoOk({ userId: "U0TEST", email: "person@example.com" }),
    });
    await getStateAdapter().set("oauth-state:google-plugin-link", {
      actor: { platform: "slack", teamId: "T0TEST", userId: "U0TEST" },
      provider: "google",
      userId: "U0TEST",
    });

    const response = await handleOAuthCallback(
      getAppContext(),
      new Request(
        "https://junior.example.com/api/oauth/callback/google?state=google-plugin-link&code=eval-oauth-code",
      ),
      "google",
      testWaitUntil,
      {
        botName: getAppContext().config.bot.userName,
        catalog: getAppContext().catalog,
      },
    );

    expect(response.status).toBe(200);
    const providers = await getAppContext()
      .sql.db()
      .select({ provider: juniorIdentities.provider })
      .from(juniorIdentities);
    expect(providers).not.toContainEqual({ provider: "google" });
  });
});
