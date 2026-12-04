import { describe, expect, it, onTestFinished } from "vitest";
import type { AppContext } from "@/app/context";
import { defineJuniorPlugins } from "@/app";
import { createTestAppContext } from "../fixtures/app-context";
import { createTestApp } from "../fixtures/test-app";

describe("test app teardown", () => {
  it("closes the app, then the app context, when the test ends", async () => {
    const closed: string[] = [];
    // Registered before the fixtures, so it runs after their teardown.
    onTestFinished(() => {
      expect(closed).toEqual(["app", "context"]);
    });

    function recordClose(name: string, context: AppContext): void {
      const close = context.close;
      context.close = async () => {
        closed.push(name);
        await close();
      };
    }

    recordClose("context", createTestAppContext());
    const { context } = await createTestApp({
      plugins: defineJuniorPlugins([]),
    });
    recordClose("app", context);
  });
});
