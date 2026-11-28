import { describe, expect, it } from "vitest";
import { getAppContext, type AppContext } from "@/app/context";
import { withCliAppContext } from "@/cli/context";
import { useAppContext } from "../../fixtures/app-context";

useAppContext();

async function waitTicks(count: number): Promise<void> {
  if (count === 0) return;
  await Promise.resolve();
  await waitTicks(count - 1);
}

describe("withCliAppContext", () => {
  it("keeps its context installed until background work ends", async () => {
    const outer = getAppContext();
    let seen: AppContext | undefined;
    let context: AppContext | undefined;

    await withCliAppContext({}, async (cliContext) => {
      context = cliContext;
      cliContext.conversationTitles.set(
        "conversation-1",
        (async () => {
          // Read the context after the command returned and its close began.
          await waitTicks(10);
          seen = getAppContext();
          return undefined;
        })(),
      );
    });

    expect(seen).toBe(context);
    expect(getAppContext()).toBe(outer);
  });

  it("reports the command error when the close after it also fails", async () => {
    const outer = getAppContext();

    await expect(
      withCliAppContext({}, async (cliContext) => {
        const close = cliContext.close;
        cliContext.close = async () => {
          await close();
          throw new Error("close failed");
        };
        throw new Error("command failed");
      }),
    ).rejects.toThrow("command failed");

    expect(getAppContext()).toBe(outer);
  });

  it("reports a close error after the command succeeds", async () => {
    const outer = getAppContext();

    await expect(
      withCliAppContext({}, async (cliContext) => {
        const close = cliContext.close;
        cliContext.close = async () => {
          await close();
          throw new Error("close failed");
        };
      }),
    ).rejects.toThrow("close failed");

    expect(getAppContext()).toBe(outer);
  });
});
