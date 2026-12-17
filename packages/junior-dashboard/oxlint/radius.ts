import { defineRule, eslintCompatPlugin } from "@oxlint/plugins";
import type { ESTree } from "@oxlint/plugins";

const LARGE_RADIUS =
  /(?<![\w-])(?:[^\s:]+:)*-?rounded(?:-(?:t|b|l|r|s|e|tl|tr|bl|br|ss|se|es|ee))?-(?:[2-4]?xl|\[(?!inherit\])[^\]]*\])(?![\w-])/;

export const largeRadiusRule = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Use the dashboard radii, `rounded-lg` and `rounded-md`, not larger or arbitrary radii.",
    },
    messages: {
      large:
        "`{{found}}` is rounder than the dashboard radii. Use `rounded-lg` for a card, row, or panel and `rounded-md` for a control, or a shared class from `client/styles.ts`, so the dashboard keeps one style.",
    },
  },
  create(context) {
    const report = (node: ESTree.Node, text: string) => {
      const match = LARGE_RADIUS.exec(text);
      if (match) {
        context.report({ node, messageId: "large", data: { found: match[0] } });
      }
    };
    return {
      Literal(node) {
        if (typeof node.value === "string") report(node, node.value);
      },
      TemplateElement(node: ESTree.TemplateElement) {
        report(node, node.value.raw);
      },
    };
  },
});

export default eslintCompatPlugin({
  meta: { name: "radius" },
  rules: { "no-large-radius": largeRadiusRule },
});
