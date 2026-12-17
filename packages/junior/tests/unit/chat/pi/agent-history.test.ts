import { type SystemMessage } from "@earendil-works/pi-ai";
import { Type } from "@sinclair/typebox";
import { describe, expect, it } from "vitest";
import { foldSystemMessages } from "@/chat/pi/agent-history";
import type { PiMessage } from "@/core/model/pi-messages";

function system(
  content: string,
  fields: Partial<SystemMessage> = {},
): SystemMessage {
  return { role: "system", content, timestamp: 0, ...fields };
}

function user(text: string): PiMessage {
  return { role: "user", content: text, timestamp: 0 };
}

describe("agent history", () => {
  it("folds system messages into their current content and sections", () => {
    const tool = {
      name: "lookup",
      description: "Look up a record.",
      parameters: Type.Object({}),
    };

    expect(
      foldSystemMessages([
        user("a"),
        system("Use the rules.", {
          sections: { skills: "<skills>a</skills>", tools: "<tools></tools>" },
          timestamp: 1,
        }),
        user("b"),
        system("", {
          sections: { skills: "<skills>b</skills>", tools: null },
          toolsAdded: [tool],
          timestamp: 2,
        }),
      ]),
    ).toEqual(
      system("Use the rules.", {
        sections: { skills: "<skills>b</skills>" },
        timestamp: 1,
      }),
    );
    expect(foldSystemMessages([user("a")])).toBeUndefined();
    expect(
      foldSystemMessages([system("", { toolsAdded: [tool] })]),
    ).toBeUndefined();
  });
});
