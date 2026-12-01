import { describe, it } from "node:test";
import { RuleTester } from "oxlint/plugins-dev";

import { pullRequestAskOneDeciderRule } from "./pull-request-ask-one-decider.ts";

RuleTester.describe = describe;
RuleTester.it = it;

const askOutsideDecider = [{ messageId: "askOutsideDecider" }];

new RuleTester({
  languageOptions: { parserOptions: { lang: "ts" } },
}).run("pull-request-ask-one-decider", pullRequestAskOneDeciderRule, {
  valid: [
    "const title = `${pullRequestAsk(action)} · #${number}`;",
    `const label = "Pull request";`,
    "// A requester, such as on Ready to merge, holds no reviewer role.",
    "const title = `Merge conflict · #${number}`;",
  ],
  invalid: [
    {
      code: `const ask = facts.review === "approved" ? "Ready to merge" : "Review requested";`,
      errors: [...askOutsideDecider, ...askOutsideDecider],
    },
    {
      code: "const title = `Ready to merge · #${number}`;",
      errors: askOutsideDecider,
    },
    {
      code: `if (label === "Review requested") return true;`,
      errors: askOutsideDecider,
    },
  ],
});
