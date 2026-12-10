/**
 * Pull request #1592 of `getsentry/junior`, which Junior opens in the ask
 * tests.
 */

import type { AppContext } from "@/app/context";
import { createHmac, generateKeyPairSync } from "node:crypto";
import { eq } from "drizzle-orm";
import { expect, vi } from "vitest";
import { turnBehavior } from "@/conversations/kind-behavior";
import { getPluginTools } from "@/chat/plugins/hooks/tools";
import { readActorIdentity } from "@/chat/plugins/viewer";
import { juniorInboxItems } from "@/db/schema";
import {
  slackDestination,
  slackSpawnInput,
  slackParentConversationId,
} from "./child-agents";

// GitHub's id of the pull request, which names its Inbox item.
export const PULL_ID = "1592000";
export const BOT = "sentry-junior[bot]";

/** The pull request in a `pull_request` webhook. */
export function pullRequest(body: string, merged: boolean, updatedAt: string) {
  return {
    body,
    closed_at: merged ? updatedAt : null,
    created_at: "2026-07-01T12:00:00.000Z",
    draft: false,
    id: Number(PULL_ID),
    merged,
    merged_at: merged ? updatedAt : null,
    number: 1592,
    title: "fix: Check",
    updated_at: updatedAt,
    user: { login: BOT },
  };
}

/** The database of the test's app. */
export const appDb = (app: AppContext) => app.sql.db();

export const API = "https://api.github.com/repos/getsentry/junior/pulls/1592";
export const PULL_URL = "https://github.com/getsentry/junior/pull/1592";
export const person = slackSpawnInput.actor;

/** The pull request as a `PullRequestCards` query reads it. */
export function cardNode(fields: Record<string, unknown>) {
  return {
    additions: 1,
    assignees: { nodes: [] },
    author: { login: BOT },
    baseRefName: "main",
    body: "",
    changedFiles: 1,
    commits: { nodes: [] },
    deletions: 1,
    headRefName: "fix/check",
    headRefOid: "head-1",
    isDraft: false,
    isInMergeQueue: false,
    mergeable: "MERGEABLE",
    merged: false,
    number: 1592,
    reviewRequests: { nodes: [] },
    state: "OPEN",
    updatedAt: "2026-07-02T12:00:00Z",
    url: PULL_URL,
    ...fields,
  };
}

export const DASHBOARD = { baseURL: "https://junior.example.com" };

/** Send a signed GitHub webhook through the app route. */
export async function sendGitHubWebhook(
  app: { fetch: (request: Request) => Response | Promise<Response> },
  event: string,
  payload: Record<string, unknown>,
): Promise<void> {
  const body = JSON.stringify({
    installation: { id: 456 },
    repository: { full_name: "getsentry/junior", id: 2001 },
    sender: { login: BOT },
    ...payload,
  });
  const response = await app.fetch(
    new Request("https://example.test/api/webhooks/github", {
      method: "POST",
      headers: {
        "x-github-delivery": `delivery-${event}-${Date.now()}`,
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

/** The state of the pull request's ask. */
export async function askStatus(app: AppContext) {
  const [ask] = await appDb(app)
    .select({ status: juniorInboxItems.status })
    .from(juniorInboxItems)
    .where(eq(juniorInboxItems.subjectId, PULL_ID));
  return ask?.status;
}

/** Open pull request #1592 from the person's Turn, as Junior does. */
export async function openPullRequest(context: AppContext): Promise<string> {
  const opened: string[] = [];
  await getPluginTools({
    app: context,
    actor: person,
    conversationId: slackParentConversationId,
    destination: slackDestination,
    egress: {
      fetch: async ({ request }) => {
        if (request.method === "POST" && request.url.endsWith("/pulls")) {
          opened.push(((await request.json()) as { body: string }).body);
        }
        return Response.json(
          { html_url: PULL_URL, number: 1592 },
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
  })["github_createPullRequest"]!.execute!(
    {
      base: "main",
      body: "Fix the check.",
      draft: false,
      head: "fix/check",
      repo: "getsentry/junior",
      title: "fix: Check",
    },
    { toolCallId: "create-pull-request" },
  );
  return opened[0]!;
}

/** Stub the GitHub App env that the plugin and its webhook route read. */
export function stubGitHubAppEnv(): void {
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
}
