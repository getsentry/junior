import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cardNode,
  createGitHubApp,
  GITHUB_REPO,
  linkGitHubMember,
  pullRequest,
  sendGitHubWebhook,
  stubGitHubApp,
  stubGraphql,
  viewerApi,
} from "../../fixtures/github-objects";
import { patchConfig } from "../../fixtures/config";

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
});
