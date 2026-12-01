import { defineRule } from "@oxlint/plugins";

// GitHub's merge gates on the pull request state that the next action reads.
const MERGE_GATES = new Set([
  "autoMerge",
  "baseOpen",
  "inMergeQueue",
  "mergeableState",
  "mergeQueueFailed",
]);

/**
 * Ban reading a Junior pull request's merge gates outside the next-action
 * module, so every merge decision agrees with the requester's next action.
 */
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
