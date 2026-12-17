import { http, HttpResponse } from "msw";
import {
  interceptTestGitHubChecksHttp,
  interceptTestGitHubIssuesHttp,
  resetTestGitHubHttpFixtures,
} from "@sentry/junior-testing/http";

export const GITHUB_API_ORIGIN = "https://api.github.com";

export function resetGitHubApiMockState(): void {
  resetTestGitHubHttpFixtures();
}

export const githubApiHandlers = [
  http.get(`${GITHUB_API_ORIGIN}/repos/:owner/:repo/deployments`, () =>
    HttpResponse.json([]),
  ),
  http.get(`${GITHUB_API_ORIGIN}/app/installations/:installationId`, () =>
    HttpResponse.json({
      permissions: {
        actions: "read",
        checks: "read",
        contents: "read",
        deployments: "read",
        metadata: "read",
        pull_requests: "read",
      },
    }),
  ),
  http.post(
    `${GITHUB_API_ORIGIN}/app/installations/:installationId/access_tokens`,
    () =>
      HttpResponse.json({
        token: "eval-github-installation-token",
        expires_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      }),
  ),
  http.get(
    `${GITHUB_API_ORIGIN}/repos/:owner/:repo/contents/.github/release.yml`,
    () => HttpResponse.json({ message: "Not Found" }, { status: 404 }),
  ),
  http.get("https://www.githubstatus.com/api/v2/incidents.json", () =>
    HttpResponse.json({ incidents: [] }),
  ),
  http.all(/^https:\/\/(api\.)?github\.com\//, async ({ request }) => {
    const url = new URL(request.url);
    const response =
      (await interceptTestGitHubChecksHttp(request, url)) ??
      (await interceptTestGitHubIssuesHttp(request, url));
    if (response) return response;
    throw new Error(
      `[HTTP MOCK] Unhandled external request: ${request.method} ${request.url}`,
    );
  }),
];
