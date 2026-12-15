import { googleGroupsPlugin } from "@sentry/junior-google";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppContext } from "@/app/context";
import { defineJuniorPlugins } from "@/app";
import { buildSandboxEgressNetworkPolicy } from "@/chat/sandbox/egress/policy";
import { createSandboxEgressCredentialToken } from "@/chat/sandbox/egress/session";
import {
  proxyVercelSandboxEgressRequest,
  toVercelNetworkPolicy,
} from "@/chat/sandbox/egress/vercel";
import { createThreadWorkQueueTestAdapter } from "../fixtures/thread-work";
import { createSlackWebhookTestClient } from "../fixtures/slack/webhook-client";
import { SUITE_EXPERIMENTAL } from "../fixtures/suite-experimental";
import { authTestOk, usersInfoOk } from "../fixtures/slack/factories/api";
import { slackEventsApiEnvelope } from "../fixtures/slack/factories/events";
import { resetTestEnv } from "../fixtures/stub-env";
import { useAppContext } from "../fixtures/app-context";
import { createTestApp } from "../fixtures/test-app";
import {
  cloudIdentityRequests,
  setCloudIdentityGroup,
} from "../msw/handlers/google-cloud-identity";
import {
  GCP_ACCESS_TOKEN,
  VERCEL_DEPLOYMENT_OIDC_TOKEN,
  workloadIdentityRequests,
} from "../msw/handlers/workload-identity";
import { mswServer } from "../msw/server";
import { findDirectoryGroupMembership } from "@/directory-groups/sql";

const testApp = useAppContext();

const GROUP = "team-security@example.com";
const SERVICE_ACCOUNT = "junior-groups@example-project.iam.gserviceaccount.com";
const WORKLOAD_IDENTITY_PROVIDER =
  "projects/123456/locations/global/workloadIdentityPools/vercel/providers/junior";
const SLACK_EMAILS: Record<string, string> = {
  UMAYA: "maya@example.com",
  UANA: "ana@example.com",
  UOTHER: "other@example.com",
};
const TWO_HOURS_MS = 2 * 60 * 60 * 1000;

describe("directory groups", () => {
  beforeEach(async () => {
    resetTestEnv({
      JUNIOR_BASE_URL: "https://junior.example.com",
      JUNIOR_SCHEDULER_SECRET: "heartbeat-secret",
      JUNIOR_SECRET: "integration-secret",
      JUNIOR_STATE_ADAPTER: "memory",
      VERCEL_OIDC_TOKEN: VERCEL_DEPLOYMENT_OIDC_TOKEN,
    });
    await testApp().state.connect();
    mswServer.use(
      http.post("https://slack.com/api/users.info", async ({ request }) => {
        const user = new URLSearchParams(await request.text()).get("user")!;
        return HttpResponse.json(
          usersInfoOk({ userId: user, email: SLACK_EMAILS[user] }),
        );
      }),
    );
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  async function startApp(guardian?: { credentialProbingGroups: string[] }) {
    const queue = createThreadWorkQueueTestAdapter();
    const slack = createSlackWebhookTestClient({
      signingSecret: "test-signing-secret",
    });
    const waitUntil = slack.waitUntil();
    const { app, context } = await createTestApp({
      allowedDomains: ["example.com"],
      allowedGroups: [GROUP],
      conversationWorkQueue: () => queue,
      guardian,
      experimental: SUITE_EXPERIMENTAL,
      plugins: defineJuniorPlugins([
        googleGroupsPlugin({
          serviceAccount: SERVICE_ACCOUNT,
          workloadIdentityProvider: WORKLOAD_IDENTITY_PROVIDER,
        }),
      ]),
      waitUntil: waitUntil.fn,
    });
    let sequence = 1;
    return {
      context,
      async heartbeat() {
        const response = await app.request("/api/internal/heartbeat", {
          headers: { authorization: "Bearer heartbeat-secret" },
        });
        expect(response.status).toBe(202);
        await waitUntil.flush();
      },
      async mention(user: string) {
        const envelope = slackEventsApiEnvelope({
          eventType: "app_mention",
          channel: "C123",
          user,
          ts: `1712345.${String(sequence++).padStart(6, "0")}`,
          text: `<@${authTestOk().user_id}> hello`,
        });
        expect((await app.fetch(slack.event(envelope))).status).toBe(200);
        await waitUntil.flush();
        return queue.queuedMessages().length;
      },
    };
  }

  it("syncs a Google group through workload identity and lets only its members start a Turn", async () => {
    setCloudIdentityGroup(GROUP, [
      "Maya@Example.com",
      "ana@example.com",
      "nested-team@example.com",
    ]);
    const app = await startApp();

    expect(await app.mention("UANA")).toBe(0);

    await app.heartbeat();
    const [sts, accessToken] = workloadIdentityRequests();
    expect(sts?.body["audience"]).toBe(
      `//iam.googleapis.com/${WORKLOAD_IDENTITY_PROVIDER}`,
    );
    expect(accessToken?.url).toBe(
      `https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/${encodeURIComponent(SERVICE_ACCOUNT)}:generateAccessToken`,
    );
    expect(accessToken?.body).toEqual({
      scope: ["https://www.googleapis.com/auth/cloud-identity.groups.readonly"],
    });
    const reads = cloudIdentityRequests();
    expect(reads.map((read) => new URL(read.url).pathname)).toEqual([
      "/v1/groups:lookup",
      "/v1/groups/group-1/memberships:searchTransitiveMemberships",
      "/v1/groups/group-1/memberships:searchTransitiveMemberships",
    ]);
    expect(new Set(reads.map((read) => read.authorization))).toEqual(
      new Set([`Bearer ${GCP_ACCESS_TOKEN}`]),
    );

    expect(await app.mention("UMAYA")).toBe(1);
    expect(await app.mention("UOTHER")).toBe(1);

    await app.heartbeat();
    expect(cloudIdentityRequests()).toHaveLength(3);
  });

  it("syncs a credential probing group without trusting its members", async () => {
    const probeGroup = "red-team@example.com";
    setCloudIdentityGroup(GROUP, ["maya@example.com"]);
    setCloudIdentityGroup(probeGroup, ["ana@example.com"]);
    const app = await startApp({ credentialProbingGroups: [probeGroup] });

    await app.heartbeat();

    expect(
      await findDirectoryGroupMembership(app.context.sql.db(), {
        email: "ana@example.com",
        groups: [probeGroup],
        nowMs: Date.now(),
      }),
    ).toBe("member");
    expect(await app.mention("UANA")).toBe(0);
  });

  it("trusts nobody when the last successful sync is older than two hours", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    setCloudIdentityGroup(GROUP, ["maya@example.com", "ana@example.com"]);
    const app = await startApp();
    await app.heartbeat();
    expect(await app.mention("UANA")).toBe(1);

    vi.setSystemTime(Date.now() + TWO_HOURS_MS + 60_000);

    expect(await app.mention("UMAYA")).toBe(1);
  });

  it("gives commands in a Sandbox no Google groups credential", async () => {
    const { context } = await startApp();

    const response = await sendFromSandbox(context, "/v1/groups:lookup");

    expect(response.status).toBe(403);
    expect(workloadIdentityRequests()).toEqual([]);
    expect(cloudIdentityRequests()).toEqual([]);
  });
});

async function sendFromSandbox(app: AppContext, path: string) {
  const host = "cloudidentity.googleapis.com";
  const credentialToken = createSandboxEgressCredentialToken(app, {
    credentials: { actor: { type: "user", userId: "U123" } },
    egressId: "sbx_google_groups",
    ttlMs: 60_000,
  });
  const policy = toVercelNetworkPolicy(
    app,
    buildSandboxEgressNetworkPolicy(app, { credentialToken }),
  ) as { allow: Record<string, Array<{ forwardURL: string }>> };
  const forwardURL = policy.allow[host]?.[0]?.forwardURL;
  if (!forwardURL) throw new Error(`Missing forwardURL for ${host}`);
  return await proxyVercelSandboxEgressRequest(
    app,
    new Request(`${forwardURL}${path}`, {
      headers: {
        authorization: "Bearer host_managed_credential",
        "vercel-forwarded-host": host,
        "vercel-forwarded-path": path,
        "vercel-forwarded-scheme": "https",
        "vercel-sandbox-oidc-token": "signed-vercel-token",
      },
    }),
    { verifyOidc: async () => ({ sandbox_id: "sbx_google_groups" }) },
  );
}
