import { describe, expect, it } from "vitest";
import {
  getBoundLogAttributes,
  logContextToAttributes,
  runWithLogAttributes,
} from "@/chat/log-context";

describe("log context", () => {
  it("restores nested async scopes", async () => {
    expect(getBoundLogAttributes()).toEqual({});

    await runWithLogAttributes(
      {
        "app.request.id": "outer",
        "messaging.destination.name": "channel",
      },
      async () => {
        expect(getBoundLogAttributes()).toEqual({
          "app.request.id": "outer",
          "messaging.destination.name": "channel",
        });

        await runWithLogAttributes({ "app.run.id": "inner" }, async () => {
          await Promise.resolve();
          expect(getBoundLogAttributes()).toEqual({
            "app.request.id": "outer",
            "app.run.id": "inner",
            "messaging.destination.name": "channel",
          });
        });

        expect(getBoundLogAttributes()).toEqual({
          "app.request.id": "outer",
          "messaging.destination.name": "channel",
        });
      },
    );

    expect(getBoundLogAttributes()).toEqual({});
  });

  it("escapes the delimiter in the ids of a Conversation tree", () => {
    expect(
      logContextToAttributes({ threadPath: ["root~1", "agent:50%"] }),
    ).toEqual({
      "gen_ai.conversation.tree": "root%7E1~agent:50%25",
      "app.conversation.root_id": "root~1",
    });
  });

  it("isolates concurrent operations", async () => {
    const seen = await Promise.all(
      ["first", "second"].map((runId) =>
        runWithLogAttributes({ "app.run.id": runId }, async () => {
          await new Promise((resolve) => setTimeout(resolve, 0));
          return getBoundLogAttributes()["app.run.id"];
        }),
      ),
    );

    expect(seen).toEqual(["first", "second"]);
    expect(getBoundLogAttributes()).toEqual({});
  });
});
