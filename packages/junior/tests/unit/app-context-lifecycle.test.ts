import { describe, expect, it } from "vitest";
import { createTestApp } from "../fixtures/test-app";

describe("createApp app context", () => {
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
