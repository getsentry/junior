import { describe, expect, it } from "vitest";
import { createApp, defineJuniorPlugins } from "@/app";
import { useAppContext } from "../fixtures/app-context";
import { useConfig } from "../fixtures/config";
import { getAppContext } from "@/app/context";

// The second test reads what the first test's teardown did.
describe("test context teardown", () => {
  useAppContext();
  let closed = false;

  it("leaves a context that createApp built after useConfig installed", async () => {
    useConfig(getAppContext(), { bot: { userName: "teardown-bot" } });
    const { context } = await createApp({ plugins: defineJuniorPlugins([]) });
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
