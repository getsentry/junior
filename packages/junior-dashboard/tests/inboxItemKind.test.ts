import type { InboxItemPayload } from "@sentry/junior/api/schema";
import { describe, expect, it } from "vitest";

import { askTypeOf } from "../src/client/inbox/inboxFilters";
import {
  inboxItemKind,
  legacyTextRepeatsHead,
} from "../src/client/inbox/inboxModel";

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

describe("legacyTextRepeatsHead", () => {
  const review = pullRequestAsk({ ask: "Review requested" });

  it("hides text that only names the state and number", () => {
    expect(
      legacyTextRepeatsHead(review, "GitHub asks you to review #91."),
    ).toBe(true);
  });

  it("keeps text that says more than the head", () => {
    expect(
      legacyTextRepeatsHead(
        review,
        "#91 has new commits since you requested changes.",
      ),
    ).toBe(false);
  });
});

describe("askTypeOf", () => {
  it("puts a plugin's pull request ask under PRs", () => {
    expect(askTypeOf(pullRequestAsk({}))).toBe("prs");
  });

  it("keeps a notice that only cites a pull request out of PRs", () => {
    // An agent's notice links the pull request, but no plugin owns it.
    expect(
      askTypeOf({ ...pullRequestAsk({ kind: "question" }), kind: "notice" }),
    ).toBe("other");
  });
});
