import { http, HttpResponse } from "msw";
import { afterEach, describe, expect, it, vi } from "vitest";
import { githubPlugin } from "@sentry/junior-github";
import { defineJuniorPlugins } from "@/app";
import {
  linkGitHubMember,
  stubGitHubApp,
  viewerApi,
} from "../../fixtures/github-objects";
import { mswServer } from "../../msw/server";
import { useAppContext } from "../../fixtures/app-context";
import { createTestApp } from "../../fixtures/test-app";

useAppContext();

describe("GitHub repository access for object links", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("asks GitHub once about a repository outside the App installation", async () => {
    stubGitHubApp();
    const repo = "https://github.com/acme/outside";
    let permissionReads = 0;
    mswServer.use(
      http.get(
        "https://api.github.com/repos/acme/outside/collaborators/:login/permission",
        () => {
          permissionReads += 1;
          return HttpResponse.json(
            { message: "Resource not accessible by integration" },
            {
              headers: { "x-accepted-github-permissions": "metadata=read" },
              status: 403,
            },
          );
        },
      ),
      http.get("https://api.github.com/repos/acme/outside/issues/7", () =>
        HttpResponse.json({
          html_url: `${repo}/issues/7`,
          number: 7,
          state: "open",
          title: "Outside issue",
        }),
      ),
      http.get(
        `${repo}/issues/7`,
        () => new HttpResponse(null, { status: 404 }),
      ),
    );
    const created = await createTestApp({
      plugins: defineJuniorPlugins([githubPlugin()]),
    });
    await linkGitHubMember(created.context);
    const read = await viewerApi(created.context, "alice@example.com");

    const first = await read(`${repo}/issues/7`);
    const readsAfterFirst = permissionReads;
    const second = await read(`${repo}/issues/7`);

    expect(first.objects.has(`${repo}/issues/7`)).toBe(false);
    expect(second.objects.has(`${repo}/issues/7`)).toBe(false);
    expect(readsAfterFirst).toBeGreaterThan(0);
    // The 403 is an answer, so the second read asks GitHub nothing.
    expect(permissionReads).toBe(readsAfterFirst);
  });
});
