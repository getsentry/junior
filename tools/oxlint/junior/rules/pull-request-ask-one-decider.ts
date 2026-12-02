import { defineRule } from "@oxlint/plugins";

import type { ESTree } from "@oxlint/plugins";

const ASK_NAME = /\b(Ready to merge|Review requested)\b/;

/**
 * Ban naming a Junior pull request's Inbox ask outside the next-action
 * module. The requester's next action is the one decision of the ask, and
 * the Inbox shows the ask that the item's title names, so no other code may
 * decide it again, such as from the card's review and merge state.
 */
export const pullRequestAskOneDeciderRule = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Name a pull request's Inbox ask only in the next-action module.",
    },
    messages: {
      askOutsideDecider:
        "Only packages/junior-github/src/webhooks/pull-request-next-action.ts names a pull request's Inbox ask. Call pullRequestAsk with the requester's next action instead of deciding it again.",
    },
  },
  create(context) {
    function check(node: ESTree.Node, text: string | null | undefined) {
      if (text && ASK_NAME.test(text)) {
        context.report({ node, messageId: "askOutsideDecider" });
      }
    }
    return {
      Literal(node) {
        if (typeof node.value === "string") check(node, node.value);
      },
      TemplateElement(node) {
        check(node, node.value.cooked);
      },
    };
  },
});
