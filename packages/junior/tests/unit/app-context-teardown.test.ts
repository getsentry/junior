import { describe, expect, it } from "vitest";
import type { AppContext } from "@/app/context";
import { defineJuniorPlugins } from "@/app";
import { createTestAppContext } from "../fixtures/app-context";
import { createTestApp } from "../fixtures/test-app";

// The second test reads what the first test's teardown did.
describe("test app teardown", () => {
  const closed: string[] = [];

  function recordClose(name: string, context: AppContext): void {
    const close = context.close;
    context.close = async () => {
      closed.push(name);
      await close();
    };
  }

  it("builds an app context, then an app", async () => {
    recordClose("context", createTestAppContext());
    const { context } = await createTestApp({
      plugins: defineJuniorPlugins([]),
    });
    recordClose("app", context);
  });

  it("closed the app, then the app context, when the test ended", () => {
    expect(closed).toEqual(["app", "context"]);
  });
});
