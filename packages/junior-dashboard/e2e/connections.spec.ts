import { expect, test } from "./test";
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

test("starts a waiting sign-in from settings", async ({ page, dashboard }) => {
  const waiting = {
    turnId: "0198f0f0-0000-7000-8000-000000000001",
    threadId: "thread-1",
  };
  const linear = {
    ...waiting,
    kind: "mcp",
    provider: "linear",
    label: "Linear",
    threadTitle: "Triage the backlog",
  };
  const github = {
    ...waiting,
    kind: "plugin",
    provider: "github",
    label: "GitHub",
    threadTitle: "Fix the flaky build",
  };
  let signInRequests = [linear, github];
  await page.route("**/api/sign-in-requests", async (route) => {
    await route.fulfill({ json: { signInRequests } });
  });
  await page.route(
    `**/api/sign-in-requests/${waiting.turnId}/mcp/linear`,
    async (route) => {
      expect(route.request().method()).toBe("POST");
      await route.fulfill({
        json: {
          authorizationUrl: "https://oauth.example.com/authorize?state=w",
        },
      });
    },
  );
  await page.route(
    `**/api/sign-in-requests/${waiting.turnId}/plugin/github`,
    async (route) => {
      signInRequests = [];
      await route.fulfill({ json: { error: "Not found." }, status: 404 });
    },
  );
  await page.context().route("https://oauth.example.com/**", async (route) => {
    await route.fulfill({ body: "Provider authorization", status: 200 });
  });

  await page.goto(`${dashboard.baseURL}/settings`);
  const section = page.getByRole("region", { name: "Waiting sign-ins" });
  await expect(
    section.getByRole("link", { name: "Triage the backlog" }),
  ).toBeVisible();
  await screenshot(page, "settings-waiting-sign-ins", { target: section });

  const popupPromise = page.waitForEvent("popup");
  await section
    .getByRole("button", { name: "Connect Linear for Triage the backlog" })
    .click();
  const popup = await popupPromise;
  await expect(popup).toHaveURL("https://oauth.example.com/authorize?state=w");

  signInRequests = [github];
  await section.getByRole("link", { name: "Triage the backlog" }).click();
  await expect(section).toBeHidden();
  await page.goBack();
  await expect(section).toBeVisible();
  await expect(section.getByRole("listitem")).toHaveCount(1);

  await section
    .getByRole("button", { name: "Connect GitHub for Fix the flaky build" })
    .click();
  await expect(
    section.getByText("This request no longer waits for a sign-in."),
  ).toBeVisible();
  await expect(section.getByRole("listitem")).toHaveCount(0);
});
