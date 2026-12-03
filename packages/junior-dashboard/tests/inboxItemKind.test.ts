import type { InboxItemPayload } from "@sentry/junior/api/schema";
import { describe, expect, it } from "vitest";

import { inboxItemKind } from "../src/client/inbox/inboxModel";
function pullRequestAsk(
  subject: Partial<InboxItemPayload["subject"]>,
): InboxItemPayload {
  // Only the fields that name the kind.
  return {
    kind: "action",
    status: "open",
    subject: {
      id: "91",
      kind: "github:pull_request",
      label: "Pull request",
      objectType: "code_change",
      url: "https://github.com/getsentry/junior/pull/91",
      ...subject,
    },
    title: "Review requested · #91",
  } as InboxItemPayload;
}

describe("inboxItemKind", () => {
  it("names a pull request ask by the ask that the plugin stores", () => {
    const object = {
      title: "Fix it",
    } as InboxItemPayload["subject"]["object"];
    // The stored ask wins over the title.
    expect(
      inboxItemKind(pullRequestAsk({ ask: "Ready to merge", object })),
    ).toBe("Ready to merge");
    expect(
      inboxItemKind(pullRequestAsk({ ask: "Review requested", object })),
    ).toBe("Review requested");
    // With no stored ask, the item does not group by a title it parses.
    expect(inboxItemKind(pullRequestAsk({}))).not.toBe("Review requested");
  });
});
