import { expect, it } from "vitest";

// This file loads the app only in a test body, so the setup sees the load
// after its own hook ran.
it("gives a test that first loads the app in its body a context", async () => {
  const { getAppContext } = await import("@/app/context");

  expect(getAppContext().config.bot).toBeDefined();
});
