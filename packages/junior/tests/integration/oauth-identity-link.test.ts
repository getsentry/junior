import { eq } from "drizzle-orm";
import { createEngineContext } from "@/turn-steps/engine-context";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { webActorFromUser } from "@/chat/actor";
import {
  createThreadId,
  recordWebThreadActivity,
} from "@/threads/actions/web-input";
import { legacyWebActorUserId } from "@/chat/credentials/legacy-web-actor-id";
import { createUserTokenStore } from "@/chat/capabilities/factory";
import { runLegacyUnlinkedOAuthTokenExpiry } from "@/chat/identities/legacy-unlinked-oauth-tokens";
import { readActorIdentity, resolveViewerUser } from "@/chat/identities/viewer";
import {
  juniorThreadEvents,
  juniorThreads,
  juniorIdentities,
} from "@/db/schema";
import { GET as handleOAuthCallback } from "@/handlers/oauth-callback";
import { createEvalProviderAccountApp } from "../fixtures/eval-provider-account";
import { testWaitUntil } from "../fixtures/oauth-callback-after-harness";
import { signInBrowserCookie } from "../fixtures/oauth-gateway";
import { usersInfoOk } from "../fixtures/slack/factories/api";
import {
  queueSlackApiResponse,
  resetSlackApiMockState,
} from "../msw/handlers/slack-api";
import { seedLinkedPerson } from "../fixtures/slack-user";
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
  });

  it("links a Slack connection through a provider-verified email when Slack has no email", async () => {
    const configured = await createEvalProviderAccountApp({
      id: "eval-account-1",
      verifiedEmails: ["personal@example.net", "person@example.com"],
    });
    const person = await resolveViewerUser(configured, "person@example.com");
    queueSlackApiResponse("users.info", {
      body: usersInfoOk({ userId: "U0TEST", email: "" }),
    });
    await configured.state.set("oauth-state:eval-oauth-email-link", {
      actor: { platform: "slack", teamId: "T0TEST", userId: "U0TEST" },
      provider: "eval-oauth",
      userId: "U0TEST",
    });

    const response = await handleOAuthCallback(
      configured,
      new Request(
        "https://junior.example.com/api/oauth/callback/eval-oauth?state=eval-oauth-email-link&code=eval-oauth-code",
        {
          headers: {
            cookie: await signInBrowserCookie(
              configured,
              "eval-oauth-email-link",
            ),
          },
        },
      ),
      "eval-oauth",
      testWaitUntil,
      {
        botName: configured.config.bot.name,
        callback: "gateway",
        catalog: configured.catalog,
        engineCtx: createEngineContext(configured),
      },
    );

    expect(response.status).toBe(200);
    const identities = await configured.sql
      .db()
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
    const configured = await createEvalProviderAccountApp({
      id: "eval-account-web",
    });
    const actor = webActorFromUser({
      displayName: "Web Person",
      email: "Web.Person@Example.com",
      id: "web-person",
    });
    await configured.state.set("oauth-state:eval-oauth-web-link", {
      actor,
      provider: "eval-oauth",
      userId: actor.userId,
    });

    const response = await handleOAuthCallback(
      configured,
      new Request(
        "https://junior.example.com/api/oauth/callback/eval-oauth?state=eval-oauth-web-link&code=eval-oauth-code",
        {
          headers: {
            cookie: await signInBrowserCookie(
              configured,
              "eval-oauth-web-link",
            ),
          },
        },
      ),
      "eval-oauth",
      testWaitUntil,
      {
        botName: configured.config.bot.name,
        callback: "gateway",
        catalog: configured.catalog,
        engineCtx: createEngineContext(configured),
      },
    );

    expect(response.status).toBe(200);
    const viewer = await readActorIdentity(configured, actor);
    expect(viewer).toMatchObject({
      identity: {
        provider: "junior",
        providerSubjectId: "web.person@example.com",
      },
      user: { email: "web.person@example.com" },
    });
    const [linked] = await configured.sql
      .db()
      .select({ userId: juniorIdentities.userId })
      .from(juniorIdentities)
      .where(eq(juniorIdentities.provider, "eval-oauth"));
    expect(linked?.userId).toBe(viewer?.user?.id);

    const threadId = createThreadId({
      actorEmail: actor.email!,
      idempotencyKey: "web-identity-link",
    });
    await recordWebThreadActivity(configured, {
      actor,
      threadId,
      nowMs: Date.parse("2026-08-21T12:00:00.000Z"),
    });
    await configured.stores.events.append(threadId, [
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
    const [conversation] = await configured.sql
      .db()
      .select({ actorIdentityId: juniorThreads.actorIdentityId })
      .from(juniorThreads)
      .where(eq(juniorThreads.threadId, threadId));
    const [event] = await configured.sql
      .db()
      .select({ actorIdentityId: juniorThreadEvents.actorIdentityId })
      .from(juniorThreadEvents)
      .where(eq(juniorThreadEvents.threadId, threadId));
    expect(conversation?.actorIdentityId).toBe(viewer?.identity.id);
    expect(event?.actorIdentityId).toBe(viewer?.identity.id);
  });

  it("does not link a plugin OAuth account as a native Google identity", async () => {
    const configured = await createEvalProviderAccountApp(
      { id: "google-sub-1", verifiedEmails: ["person@example.com"] },
      { name: "google" },
    );
    await resolveViewerUser(configured, "person@example.com");
    queueSlackApiResponse("users.info", {
      body: usersInfoOk({ userId: "U0TEST", email: "person@example.com" }),
    });
    await configured.state.set("oauth-state:google-plugin-link", {
      actor: { platform: "slack", teamId: "T0TEST", userId: "U0TEST" },
      provider: "google",
      userId: "U0TEST",
    });

    const response = await handleOAuthCallback(
      configured,
      new Request(
        "https://junior.example.com/api/oauth/callback/google?state=google-plugin-link&code=eval-oauth-code",
        {
          headers: {
            cookie: await signInBrowserCookie(configured, "google-plugin-link"),
          },
        },
      ),
      "google",
      testWaitUntil,
      {
        botName: configured.config.bot.name,
        callback: "gateway",
        catalog: configured.catalog,
        engineCtx: createEngineContext(configured),
      },
    );

    expect(response.status).toBe(200);
    const providers = await configured.sql
      .db()
      .select({ provider: juniorIdentities.provider })
      .from(juniorIdentities);
    expect(providers).not.toContainEqual({ provider: "google" });
  });
  it("expires tokens that reached no linked identity so the person connects again", async () => {
    const configured = await createEvalProviderAccountApp({ id: "unused" });
    await seedLinkedPerson(configured, {
      email: "slack.person@example.com",
      slackUserId: "U0OLD",
    });
    const webPerson = await resolveViewerUser(
      configured,
      "web.person@example.com",
    );
    await seedLinkedPerson(configured, {
      email: "linked@example.com",
      linked: { provider: "eval-oauth", subjectId: "linked-account" },
      slackUserId: "U0LINKED",
    });
    const tokens = createUserTokenStore(configured);
    const saved = { accessToken: "access", refreshToken: "refresh" };
    const legacyWebKey = legacyWebActorUserId(webPerson!.email);
    await tokens.set("U0OLD", "eval-oauth", saved);
    await tokens.set(legacyWebKey, "eval-oauth", saved);
    await tokens.set("U0LINKED", "eval-oauth", saved);

    await runLegacyUnlinkedOAuthTokenExpiry(configured);

    await expect(tokens.get("U0OLD", "eval-oauth")).resolves.toBeUndefined();
    await expect(
      tokens.get(legacyWebKey, "eval-oauth"),
    ).resolves.toBeUndefined();
    await expect(tokens.get("U0LINKED", "eval-oauth")).resolves.toMatchObject(
      saved,
    );
  });
});
