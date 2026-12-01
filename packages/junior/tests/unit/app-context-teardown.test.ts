import { describe, expect, it } from "vitest";
import { defineJuniorPlugins } from "@/app";
import { useAppContext } from "../fixtures/app-context";
import { createTestApp } from "../fixtures/test-app";
import { useConfig } from "../fixtures/config";

// The second test reads what the first test's teardown did.
describe("test context teardown", () => {
  const testApp = useAppContext();
  let closed = false;

  it("leaves a context that createApp built after useConfig installed", async () => {
    useConfig(testApp(), {
      bot: { userName: "teardown-bot" },
    });
    const { context } = await createTestApp({
      plugins: defineJuniorPlugins([]),
    });
    const close = context.close;
    context.close = async () => {
      closed = true;
      await close();
    };
  });

  it("closed that context when the test ended", () => {
    expect(closed).toBe(true);
  });
});
