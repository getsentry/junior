import { defineRule, eslintCompatPlugin } from "@oxlint/plugins";
import type { ESTree } from "@oxlint/plugins";

const NON_TEXT_INPUT_TYPES = new Set([
  "button",
  "checkbox",
  "color",
  "file",
  "hidden",
  "image",
  "radio",
  "range",
  "reset",
  "submit",
]);

function inputType(node: ESTree.JSXOpeningElement): string | undefined {
  const attribute = node.attributes.find(
    (item) =>
      item.type === "JSXAttribute" &&
      item.name.type === "JSXIdentifier" &&
      item.name.name === "type",
  );
  if (!attribute || attribute.type !== "JSXAttribute") return "";
  const value = attribute.value;
  if (value?.type === "Literal" && typeof value.value === "string") {
    return value.value;
  }
  if (
    value?.type === "JSXExpressionContainer" &&
    value.expression.type === "Literal" &&
    typeof value.expression.value === "string"
  ) {
    return value.expression.value;
  }
  return undefined;
}

export const noRawTextControlRule = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Render text boxes with the components/ui text controls so Ctrl+Enter and Cmd+Enter send the form everywhere.",
    },
    messages: {
      rawTextControl:
        "Use `Input`, `Textarea`, or `BareTextarea` from `components/ui` instead of `<{{name}}>`, so Ctrl+Enter and Cmd+Enter send the form.",
      primitiveImport:
        "Use `Input` from `components/ui/input` instead of the Base UI input, so Ctrl+Enter and Cmd+Enter send the form.",
    },
  },
  createOnce(context) {
    return {
      ImportDeclaration(node) {
        if (node.source.value === "@base-ui/react/input") {
          context.report({ node, messageId: "primitiveImport" });
        }
      },
      JSXOpeningElement(node) {
        if (node.name.type !== "JSXIdentifier") return;
        const name = node.name.name;
        if (name === "input") {
          const type = inputType(node);
          if (type !== undefined && NON_TEXT_INPUT_TYPES.has(type)) return;
        } else if (name !== "textarea") {
          return;
        }
        context.report({ node, messageId: "rawTextControl", data: { name } });
      },
    };
  },
});

export default eslintCompatPlugin({
  meta: { name: "text-control" },
  rules: { "no-raw-text-control": noRawTextControlRule },
});
