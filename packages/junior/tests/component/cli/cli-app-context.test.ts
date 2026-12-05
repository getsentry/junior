import { describe, expect, it } from "vitest";
import { withCliAppContext } from "@/cli/context";

async function waitTicks(count: number): Promise<void> {
  if (count === 0) return;
  await Promise.resolve();
  await waitTicks(count - 1);
}

describe("withCliAppContext", () => {
  it("closes its context after background work ends", async () => {
    let closedBeforeWork: boolean | undefined;
    let closed = false;

    await withCliAppContext({ env: process.env }, async (cliContext) => {
      const close = cliContext.close;
      cliContext.close = async () => {
        await close();
        closed = true;
      };
      cliContext.conversationTitles.set(
        "conversation-1",
        (async () => {
          // Finish after the command returned and its close began.
          await waitTicks(10);
          closedBeforeWork = closed;
          return undefined;
        })(),
      );
    });

    expect(closedBeforeWork).toBe(false);
    expect(closed).toBe(true);
  });

  it("reports the command error when the close after it also fails", async () => {
    await expect(
      withCliAppContext({ env: process.env }, async (cliContext) => {
        const close = cliContext.close;
        cliContext.close = async () => {
          await close();
          throw new Error("close failed");
        };
        throw new Error("command failed");
      }),
    ).rejects.toThrow("command failed");
  });

  it("reports a close error after the command succeeds", async () => {
    await expect(
      withCliAppContext({ env: process.env }, async (cliContext) => {
        const close = cliContext.close;
        cliContext.close = async () => {
          await close();
          throw new Error("close failed");
        };
      }),
    ).rejects.toThrow("close failed");
  });
});
