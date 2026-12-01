import { describe, it } from "node:test";
import { RuleTester } from "oxlint/plugins-dev";

import { pullRequestMergeGatesOneReaderRule } from "./pull-request-merge-gates-one-reader.ts";

RuleTester.describe = describe;
RuleTester.it = it;

const gateOutsideReader = [{ messageId: "gateOutsideReader" }];

new RuleTester({
  languageOptions: { parserOptions: { lang: "ts" } },
}).run(
  "pull-request-merge-gates-one-reader",
  pullRequestMergeGatesOneReaderRule,
  {
    valid: [
      "if (conflictGone(state)) close();",
      "const next = nextAction(state, requester, previous);",
      "const { autoMergeRequest } = pullRequest;",
      "const state = { baseOpen: false };",
    ],
    invalid: [
      { code: "if (state.baseOpen) return;", errors: gateOutsideReader },
      {
        code: `const clean = state.mergeableState === "clean";`,
        errors: gateOutsideReader,
      },
      {
        code: "const queued = state.inMergeQueue || state.autoMerge;",
        errors: [...gateOutsideReader, ...gateOutsideReader],
      },
      {
        code: "if (state?.mergeQueueFailed) return;",
        errors: gateOutsideReader,
      },
    ],
  },
);
