import { afterEach, describe, expect, it, vi } from "vitest";
import { http, HttpResponse } from "msw";
import {
  cardNode,
  createGitHubApp,
  GITHUB_API,
  GITHUB_REPO,
  linkGitHubMember,
  pullRequest,
  sendGitHubWebhook,
  stubGitHubApp,
  stubGraphql,
  viewerApi,
} from "../../fixtures/github-objects";
import { patchConfig } from "../../fixtures/config";
import { mswServer } from "../../msw/server";

const ON_DASHBOARD = { dashboard: { baseURL: "https://junior.example.com" } };

describe("GitHub pull request card in a merge queue", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("shows a pull request in the merge queue as queued until GitHub dequeues it", async () => {
    stubGitHubApp();
    stubGraphql({ cards: [{ ...cardNode(34), isInMergeQueue: true }] });
    const { app, context: created } = await createGitHubApp();
    const configured = patchConfig(created, ON_DASHBOARD);
    await linkGitHubMember(configured);
    const read = await viewerApi(configured, "alice@example.com");
    const url = `${GITHUB_REPO}/pull/34`;
    vi.useFakeTimers({ toFake: ["Date"] });
    const start = Date.parse("2026-01-02T06:00:00Z");
    vi.setSystemTime(start);
    expect((await read(url)).objects.get(url)?.status).toBe("queued");

    // Webhook payloads do not say whether a pull request is queued. Only
    // `enqueued` and `dequeued` change it, and other actions keep it.
    const statusAfter = async (offset: number, action: string) => {
      vi.setSystemTime(start + offset * 1000);
      await sendGitHubWebhook(app, "pull_request", {
        action,
        pull_request: pullRequest(34, {
          head: { ref: "feat/34", sha: "ddd444" },
          updated_at: new Date(start + offset * 1000).toISOString(),
        }),
      });
      return (await read(url)).objects.get(url)?.status;
    };
    expect(await statusAfter(10, "dequeued")).toBe("open");
    expect(await statusAfter(20, "enqueued")).toBe("queued");
    expect(await statusAfter(30, "labeled")).toBe("queued");
    expect(await statusAfter(40, "dequeued")).toBe("open");
  });

  it("keeps a queued pull request queued when a REST read refreshes its card", async () => {
    stubGitHubApp();
    let pullReads = 0;
    mswServer.use(
      http.get(`${GITHUB_API}/issues/34`, () =>
        HttpResponse.json({
          ...pullRequest(34),
          html_url: `${GITHUB_REPO}/pull/34`,
          pull_request: {},
        }),
      ),
      http.get(`${GITHUB_API}/pulls/34`, () => {
        pullReads += 1;
        return HttpResponse.json(pullRequest(34));
      }),
    );
    const { app, context: created } = await createGitHubApp();
    const configured = patchConfig(created, ON_DASHBOARD);
    await linkGitHubMember(configured);
    const read = await viewerApi(configured, "alice@example.com");
    // A linked `owner/repo#34` reads the issues API, then the pulls API,
    // and neither says whether the pull request is queued.
    const url = `${GITHUB_REPO}/issues/34`;
    vi.useFakeTimers({ toFake: ["Date"] });
    const start = Date.parse("2026-01-02T06:00:00Z");
    vi.setSystemTime(start);
    expect((await read(url)).objects.get(url)?.status).toBe("open");

    await sendGitHubWebhook(app, "pull_request", {
      action: "enqueued",
      pull_request: pullRequest(34, {
        updated_at: new Date(start + 10_000).toISOString(),
      }),
    });
    expect((await read(url)).objects.get(url)?.status).toBe("queued");

    // Past the entry's TTL, the next read loads the pull request again.
    vi.setSystemTime(start + 2 * 60 * 60_000);
    expect((await read(url)).objects.get(url)?.status).toBe("queued");
    expect(pullReads).toBe(2);
  });
});
