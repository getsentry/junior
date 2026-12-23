import { expect, test } from "./test";
import { NOW_MS } from "../src/mock-reporting/fixtures";
import { screenshot } from "./screenshot";

const githubConnection = {
  connected: false,
  description: "GitHub repository and development workflow context.",
  displayName: "GitHub",
  provider: "github",
};

test("connects and disconnects a plugin account from settings", async ({
  page,
  dashboard,
}) => {
  let connected = true;
  const requests: string[] = [];
  await page.route("**/api/connections", async (route) => {
    await route.fulfill({
      json: {
        connections: [
          connected
            ? {
                ...githubConnection,
                account: {
                  label: "octocat",
                  url: "https://github.com/octocat",
                },
                connected: true,
              }
            : githubConnection,
        ],
      },
    });
  });
  await page.route("**/api/connections/github", async (route) => {
    const method = route.request().method();
    requests.push(method);
    if (method === "DELETE") {
      connected = false;
      await route.fulfill({ json: { disconnected: true } });
      return;
    }
    await route.fulfill({
      json: {
        authorizationUrl: "https://oauth.example.com/authorize?state=s",
      },
    });
  });
  await page.context().route("https://oauth.example.com/**", async (route) => {
    await route.fulfill({ body: "Provider authorization", status: 200 });
  });

  await page.goto(`${dashboard.baseURL}/settings/connections`);
  await expect(page.getByRole("heading", { name: "Identities" })).toBeVisible();
  await expect(page.getByRole("link", { name: "octocat" })).toBeVisible();
  await screenshot(page, "settings-connections");

  await page.getByRole("button", { name: "Disconnect GitHub" }).click();
  const connectButton = page.getByRole("button", { name: "Connect GitHub" });
  await expect(connectButton).toBeVisible();

  const popupPromise = page.waitForEvent("popup");
  await connectButton.click();
  const popup = await popupPromise;
  await expect(popup).toHaveURL("https://oauth.example.com/authorize?state=s");
  expect(requests).toEqual(["DELETE", "POST"]);
});

test("connects a waiting sign-in from settings", async ({
  page,
  dashboard,
}) => {
  const request = {
    threadId: "thread-1",
    turnId: "turn-1",
    kind: "mcp",
    provider: "linear",
  };
  const posts: Array<{ path: string; body: unknown }> = [];
  await page.route("**/api/sign-in-requests", async (route) => {
    await route.fulfill({
      json: {
        signInRequests: [
          {
            ...request,
            label: "Linear",
            threadTitle: "Triage the backlog",
            requestedAtMs: NOW_MS - 2 * 24 * 60 * 60 * 1000,
          },
        ],
      },
    });
  });
  await page.route("**/api/sign-in-requests/*", async (route) => {
    const path = new URL(route.request().url()).pathname;
    posts.push({ path, body: route.request().postDataJSON() });
    await route.fulfill({
      json: {
        status: "redirect",
        authorizationUrl: "https://oauth.example.com/authorize?state=w",
      },
    });
  });
  await page.context().route("https://oauth.example.com/**", async (route) => {
    await route.fulfill({ body: "Provider authorization", status: 200 });
  });

  await page.goto(`${dashboard.baseURL}/settings/connections`);
  const section = page.getByRole("region", { name: "Waiting sign-ins" });
  await expect(
    section.getByRole("link", { name: "Triage the backlog" }),
  ).toBeVisible();
  await screenshot(page, "settings-waiting-sign-ins");

  const popupPromise = page.waitForEvent("popup");
  await section.getByRole("button", { name: "Connect Linear" }).click();
  const popup = await popupPromise;
  await expect(popup).toHaveURL("https://oauth.example.com/authorize?state=w");
  expect(posts).toEqual([
    { path: "/api/sign-in-requests/connect", body: request },
  ]);
});

test("drops a waiting sign-in that ended before Connect", async ({
  page,
  dashboard,
}) => {
  let waiting = true;
  let lists = 0;
  await page.route("**/api/sign-in-requests", async (route) => {
    lists += 1;
    await route.fulfill({
      json: {
        signInRequests: waiting
          ? [
              {
                threadId: "thread-1",
                turnId: "turn-1",
                kind: "plugin",
                provider: "github",
                label: "GitHub",
                requestedAtMs: NOW_MS,
              },
            ]
          : [],
      },
    });
  });
  await page.route("**/api/sign-in-requests/*", async (route) => {
    waiting = false;
    await route.fulfill({
      json: { error: "Sign-in request not found." },
      status: 404,
    });
  });

  await page.goto(`${dashboard.baseURL}/settings/connections`);
  const section = page.getByRole("region", { name: "Waiting sign-ins" });
  await section.getByRole("button", { name: "Connect GitHub" }).click();

  await expect(section).toBeHidden();
  expect(lists).toBe(2);
});
