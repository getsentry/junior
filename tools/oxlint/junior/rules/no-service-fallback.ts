import { defineRule } from "@oxlint/plugins";

import type { ESTree, Scope, SourceCode, Variable } from "@oxlint/plugins";

function resolveVariable(
  sourceCode: SourceCode,
  identifier: ESTree.IdentifierReference | ESTree.BindingIdentifier,
): Variable | null {
  let scope: Scope | null = sourceCode.getScope(identifier);
  while (scope !== null) {
    const variable = scope.set.get(identifier.name);
    if (variable !== undefined) return variable;
    scope = scope.upper;
  }
  return null;
}

function isAsyncFunction(node: ESTree.Node | null | undefined): boolean {
  return (
    (node?.type === "FunctionDeclaration" ||
      node?.type === "ArrowFunctionExpression" ||
      node?.type === "FunctionExpression") &&
    node.async
  );
}

function isServiceImplementation(
  sourceCode: SourceCode,
  node: ESTree.Expression,
): node is ESTree.IdentifierReference {
  if (node.type !== "Identifier" || !/^[a-z]/.test(node.name)) return false;
  const variable = resolveVariable(sourceCode, node);
  if (variable?.scope.type !== "module") return false;
  return variable.defs.some(
    (definition) =>
      definition.type === "ImportBinding" ||
      (definition.type === "FunctionName" &&
        isAsyncFunction(definition.node)) ||
      (definition.type === "Variable" &&
        definition.node.type === "VariableDeclarator" &&
        isAsyncFunction(definition.node.init)),
  );
}

function isFieldRead(node: ESTree.Node): boolean {
  const parent = node.parent;
  return (
    parent?.type === "MemberExpression" &&
    parent.object === node &&
    !(
      parent.parent?.type === "CallExpression" &&
      parent.parent.callee === parent
    )
  );
}

function isReadAsData(variable: Variable | null): boolean {
  if (variable === null) return false;
  const reads = variable.references.filter((reference) => reference.isRead());
  return (
    reads.length > 0 && reads.every((read) => isFieldRead(read.identifier))
  );
}

function isFallbackReadAsData(
  sourceCode: SourceCode,
  node: ESTree.LogicalExpression,
): boolean {
  const parent = node.parent;
  if (
    parent?.type === "VariableDeclarator" &&
    parent.init === node &&
    parent.id.type === "Identifier"
  ) {
    return isReadAsData(resolveVariable(sourceCode, parent.id));
  }
  return isFieldRead(node);
}

function isParameterDefault(node: ESTree.AssignmentPattern): boolean {
  let current: ESTree.Node | null = node.parent;
  while (current?.type === "Property" || current?.type === "ObjectPattern") {
    current = current.parent;
  }
  return (
    current?.type === "FunctionDeclaration" ||
    current?.type === "FunctionExpression" ||
    current?.type === "ArrowFunctionExpression" ||
    (current?.type === "AssignmentPattern" &&
      current.left.type === "ObjectPattern")
  );
}

export const noServiceFallbackRule = defineRule({
  meta: {
    type: "suggestion",
    docs: {
      description:
        "Disallow optional services that fall back to the production function or service.",
    },
    messages: {
      fallback:
        "Call `{{name}}` directly. An optional service that falls back to the production function is test-only dependency injection: test the real path, or fake the edge with a test adapter (policies/test-adapters.md). If production callers choose the service, make it required (policies/interface-design.md, Services).",
    },
  },
  create(context) {
    const { sourceCode } = context;
    return {
      LogicalExpression(node) {
        if (node.operator !== "??" && node.operator !== "||") return;
        if (node.left.type !== "MemberExpression") return;
        if (!isServiceImplementation(sourceCode, node.right)) return;
        if (isFallbackReadAsData(sourceCode, node)) return;
        context.report({
          node,
          messageId: "fallback",
          data: { name: node.right.name },
        });
      },
      AssignmentPattern(node) {
        if (!isServiceImplementation(sourceCode, node.right)) return;
        if (!isParameterDefault(node)) return;
        if (
          node.left.type === "Identifier" &&
          isReadAsData(resolveVariable(sourceCode, node.left))
        ) {
          return;
        }
        context.report({
          node,
          messageId: "fallback",
          data: { name: node.right.name },
        });
      },
    };
  },
});
