import { defineRule } from "@oxlint/plugins";

const MERGE_GATES = new Set([
  "autoMerge",
  "baseOpen",
  "inMergeQueue",
  "mergeableState",
  "mergeQueueFailed",
]);

export const pullRequestMergeGatesOneReaderRule = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Read a pull request's merge gates only in the next-action module.",
    },
    messages: {
      gateOutsideReader:
        "Only packages/junior-github/src/webhooks/pull-request-next-action.ts reads a pull request's merge gates. Add or reuse a function there, such as nextAction or conflictGone.",
    },
  },
  create(context) {
    return {
      MemberExpression(node) {
        if (
          !node.computed &&
          node.property.type === "Identifier" &&
          MERGE_GATES.has(node.property.name)
        ) {
          context.report({ node, messageId: "gateOutsideReader" });
        }
      },
    };
  },
});
