import type { AnnotationAction } from "@sentry/junior-plugin-api";
import {
  isLinearUuid,
  LINEAR_ISSUE_KEY,
  LINEAR_TEAM_KEY,
} from "./issue-team.js";

export type LinearWriteTarget =
  | { kind: "teamKey"; key: string }
  | { kind: "issueId"; id: string }
  | { kind: "named"; named: string }
  | { kind: "none" };

type Input = Record<string, unknown>;

interface LinearWriteTool {
  target(input: Input): LinearWriteTarget;
  footerField?(input: Input): "description" | "body" | undefined;
  issueAction?(input: Input): AnnotationAction;
}

const text = (value: unknown) =>
  typeof value === "string" && value ? value : undefined;

function teamTarget(value: unknown): LinearWriteTarget {
  const named = text(value);
  if (!named) return { kind: "none" };
  return LINEAR_TEAM_KEY.test(named)
    ? { kind: "teamKey", key: named }
    : { kind: "named", named };
}

function issueTarget(value: unknown): LinearWriteTarget {
  const named = text(value);
  if (!named) return { kind: "none" };
  const key = LINEAR_ISSUE_KEY.exec(named)?.[1];
  if (key) return { kind: "teamKey", key };
  return isLinearUuid(named)
    ? { kind: "issueId", id: named }
    : { kind: "named", named };
}

function descriptionFooter(input: Input) {
  const description = input["description"];
  const hasDescription =
    typeof description === "string" && !!description.trim();
  return hasDescription || input["template"] === undefined
    ? "description"
    : undefined;
}

export const LINEAR_WRITE_TOOLS: ReadonlyMap<string, LinearWriteTool> = new Map<
  string,
  LinearWriteTool
>([
  [
    "save_issue",
    {
      target: (input) =>
        text(input["team"])
          ? teamTarget(input["team"])
          : issueTarget(input["id"]),
      footerField: (input) =>
        input["id"] === undefined ? descriptionFooter(input) : undefined,
      issueAction: (input) =>
        input["id"] === undefined ? "created" : "changed",
    },
  ],
  [
    "save_comment",
    {
      target: (input) => issueTarget(input["issueId"]),
      footerField: (input) => (input["id"] === undefined ? "body" : undefined),
    },
  ],
]);
