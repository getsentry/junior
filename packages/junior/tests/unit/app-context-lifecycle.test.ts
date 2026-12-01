import { describe, expect, it } from "vitest";
import { getAppContext } from "@/app/context";
import { useAppContext } from "../fixtures/app-context";
import { createTestApp } from "../fixtures/test-app";

useAppContext();

describe("createApp app context", () => {
  it("rolls back the app context when a later startup step fails", async () => {
    const { context } = await createTestApp();

    await expect(
      createTestApp({
        conversationWorkQueue: () => {
          throw new Error("queue failed");
        },
      }),
    ).rejects.toThrow("queue failed");
    expect(getAppContext()).toBe(context);
  });

  it("puts back the replaced context when an app's context closes", async () => {
    const testContext = getAppContext();
    const first = await createTestApp();
    const second = await createTestApp();

    await second.context.close();
    expect(getAppContext()).toBe(first.context);
    expect(getAppContext().config).toBe(first.context.config);
    await first.context.close();
    expect(getAppContext()).toBe(testContext);
  });

  it("fails every use of a closed app's SQL pool and state", async () => {
    const { context } = await createTestApp();
    await context.close();

    expect(() => context.sql.db()).toThrow("sql pool is closed");
    expect(() => context.sql.transaction(async () => undefined)).toThrow(
      "sql pool is closed",
    );
    await expect(
      Promise.resolve().then(() => context.state.get("key")),
    ).rejects.toThrow("state adapter is closed");
  });
});
