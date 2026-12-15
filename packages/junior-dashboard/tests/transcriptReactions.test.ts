import { describe, expect, it } from "vitest";
import type { ThreadReportEventData } from "@sentry/junior/api/schema";

import { transcriptMessagesFromEvents } from "../src/client/threads/eventTranscript";

const at = "2026-01-01T00:00:00.000Z";

describe("transcript reactions", () => {
  it("shows each reaction once on the Message that it targets", () => {
    const data: ThreadReportEventData[] = [
      { type: "message", messageId: "ask", role: "user", text: "ship it" },
      { type: "reaction_added", messageId: "ask", emoji: "tada" },
      { type: "reaction_added", messageId: "ask", emoji: "eyes" },
      { type: "reaction_added", messageId: "ask", emoji: "tada" },
      { type: "reaction_added", messageId: "gone", emoji: "eyes" },
    ];
    const messages = transcriptMessagesFromEvents(
      data.map((each, seq) => ({ seq, createdAt: at, data: each })),
      [],
    );

    expect(messages).toHaveLength(1);
    expect(messages[0]?.reactions).toEqual(["tada", "eyes"]);
  });
});
