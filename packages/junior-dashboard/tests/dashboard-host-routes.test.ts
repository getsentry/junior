import type { AppContext } from "@/app/context";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { defineJuniorPlugins } from "@sentry/junior";
import { createDashboardApp } from "../src/app";
import { mockBuiltSystemPrompts } from "../../junior/tests/fixtures/built-system-prompts";
import { installTestAppContext } from "../../junior/tests/fixtures/app-context";
import { createTestApp } from "../../junior/tests/fixtures/test-app";

let appContext: AppContext;
beforeEach(() => {
  appContext = installTestAppContext();
});

function concreteRoutePath(path: string): string | undefined {
  if (path === "*" || path === "/*") {
    return undefined;
  }
  return path.replaceAll(/:[^/]+/g, "contract").replace(/\*$/, "contract");
}

afterEach(() => {
  vi.doUnmock("#junior/config");
  vi.doUnmock("#junior/system-prompts");
});

it("forwards every dashboard route through the Junior app", async () => {
  const registeredDashboard = createDashboardApp({
    app: appContext,
    agentName: "Junior",
    authRequired: false,
  });
  const registeredRoutes = registeredDashboard.routes
    .map((route) => ({
      method: route.method === "ALL" ? "GET" : route.method,
      path: concreteRoutePath(route.path),
    }))
    .filter(
      (route): route is { method: string; path: string } =>
        route.path !== undefined,
    );
  const createForwardingDashboard = vi.fn(() => ({
    fetch(request: Request) {
      return new Response(`dashboard:${new URL(request.url).pathname}`);
    },
  }));
  vi.doMock("#junior/config", () => ({
    botName: "junior",
    createDashboardApp: createForwardingDashboard,
    functionMaxDurationSeconds: undefined,
    dashboard: {
      authRequired: false,
    },
    pluginRuntimeRegistrations: [],
    pluginSet: defineJuniorPlugins([]),
    plugins: undefined,
  }));
  mockBuiltSystemPrompts();
  const { app } = await createTestApp();

  for (const route of registeredRoutes) {
    const response = await app.fetch(
      new Request(`http://localhost${route.path}`, {
        method: route.method,
      }),
    );
    expect(
      await response.text(),
      `${route.method} ${route.path} was not forwarded`,
    ).toBe(`dashboard:${route.path}`);
  }
});
