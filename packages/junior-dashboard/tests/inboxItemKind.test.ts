import type { InboxItemPayload } from "@sentry/junior/api/schema";
import { describe, expect, it } from "vitest";

import { inboxItemKind } from "../src/client/inbox/inboxModel";
function pullRequestAsk(
  subject: Partial<InboxItemPayload["subject"]>,
  title = "Review requested · #91",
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
    title,
  } as InboxItemPayload;
}

describe("inboxItemKind", () => {
  it("names a pull request ask by the title that the plugin wrote", () => {
    const object = {
      title: "Fix it",
    } as InboxItemPayload["subject"]["object"];
    expect(
      inboxItemKind(pullRequestAsk({ object }, "Ready to merge · #91")),
    ).toBe("Ready to merge");
    // An approved card does not make a review ask a merge ask, such as for
    // a pull request above an open base.
    expect(inboxItemKind(pullRequestAsk({ object }))).toBe("Review requested");
    expect(inboxItemKind(pullRequestAsk({}))).toBe("Review requested");
  });
});
