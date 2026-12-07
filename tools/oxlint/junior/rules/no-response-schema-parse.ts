import path from "node:path";
import { fileURLToPath } from "node:url";

import { defineRule } from "@oxlint/plugins";

import type { ESTree } from "@oxlint/plugins";

const parseMethods = new Set([
  "parse",
  "parseAsync",
  "safeParse",
  "safeParseAsync",
]);
const REPO_ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const SRC = path.join(REPO_ROOT, "packages/junior/src");

/**
 * Tell if an import source names a response schema module: `api/schema.ts`,
 * a file in `api/schema/`, or a feature module's `schema.ts` or `schema/`,
 * such as `inbox/schema.ts`. `db/` holds tables and `api/acp` the ACP wire
 * format, so neither counts.
 */
function isResponseSchemaSource(source: string, filename: string): boolean {
  let resolved: string;
  if (source.startsWith("@/")) resolved = path.join(SRC, source.slice(2));
  else if (source.startsWith(".")) {
    resolved = path.resolve(path.dirname(filename), source);
  } else return false;
  const relative = path.relative(SRC, resolved).split(path.sep).join("/");
  if (relative.startsWith("..")) return false;
  if (relative === "api/schema" || relative.startsWith("api/schema/")) {
    return true;
  }
  const [top] = relative.split("/");
  if (top === "db" || top === "api") return false;
  return /(^|\/)schema(\/|$)/.test(relative);
}

function memberName(node: ESTree.MemberExpression): string | null {
  return !node.computed && node.property.type === "Identifier"
    ? node.property.name
    : null;
}

/**
 * Report a parse of a response schema. `jsonResponse` parses
 * every REST response against its schema, so a reader that parses the same
 * value first does the work twice.
 */
export const noResponseSchemaParseRule = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Parse a response schema only in `jsonResponse`, or at a real input edge.",
    },
    messages: {
      responseSchemaParse:
        "Do not parse `{{name}}` here. `jsonResponse` parses the response. If this is a real edge, such as request input, a stored read, or plugin input, disable this rule on the line and name the edge.",
    },
  },
  create(context) {
    const schemas = new Set<string>();
    const namespaces = new Set<string>();
    return {
      ImportDeclaration(node) {
        if (node.importKind === "type") return;
        if (!isResponseSchemaSource(node.source.value, context.filename)) {
          return;
        }
        for (const specifier of node.specifiers) {
          if (specifier.type === "ImportNamespaceSpecifier") {
            namespaces.add(specifier.local.name);
          } else if (
            specifier.type === "ImportSpecifier" &&
            specifier.importKind !== "type"
          ) {
            schemas.add(specifier.local.name);
          }
        }
      },
      CallExpression(node) {
        const callee = node.callee;
        if (callee.type !== "MemberExpression") return;
        const method = memberName(callee);
        if (!method || !parseMethods.has(method)) return;
        const target = callee.object;
        let name: string | null = null;
        if (target.type === "Identifier" && schemas.has(target.name)) {
          name = target.name;
        } else if (
          target.type === "MemberExpression" &&
          target.object.type === "Identifier" &&
          namespaces.has(target.object.name)
        ) {
          name = memberName(target);
        }
        if (name) {
          context.report({
            node: callee,
            messageId: "responseSchemaParse",
            data: { name },
          });
        }
      },
    };
  },
});
