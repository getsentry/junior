import type { AnnotationAction } from "@sentry/junior-plugin-api";
import * as z from "zod";
import { isLinearUuid, LINEAR_ISSUE_KEY, LINEAR_TEAM_KEY } from "./teams.js";

export type LinearWriteTarget =
  | {
      kind: "teamKey" | "teamName" | "teamId" | "issueId" | "unknown";
      value: string;
    }
  | { kind: "newThread" }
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
  if (LINEAR_TEAM_KEY.test(named)) return { kind: "teamKey", value: named };
  return { kind: isLinearUuid(named) ? "teamId" : "teamName", value: named };
}

function issueTarget(value: unknown): LinearWriteTarget {
  const named = text(value);
  if (!named) return { kind: "none" };
  const key = LINEAR_ISSUE_KEY.exec(named)?.[1];
  if (key) return { kind: "teamKey", value: key };
  return { kind: isLinearUuid(named) ? "issueId" : "unknown", value: named };
}

const teamRef = z.union([
  z.object({ key: z.string() }),
  z.object({ id: z.string() }),
]);
const idRef = z.object({ id: z.string() });
const commentTarget = z.object({ type: z.string(), id: z.string() });
const NEW_THREAD_PARENTS = new Set([
  "Document",
  "Initiative",
  "Issue",
  "Project",
  "ProjectMilestone",
]);

function teamRefTarget(value: unknown): LinearWriteTarget {
  const team = teamRef.safeParse(value).data;
  if (!team) return { kind: "none" };
  return teamTarget("key" in team ? team.key : team.id);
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
      target: (input) =>
        input["id"] === undefined && input["parentId"] === undefined
          ? { kind: "newThread" }
          : issueTarget(input["issueId"]),
      footerField: (input) => (input["id"] === undefined ? "body" : undefined),
    },
  ],
  [
    "CreateIssue",
    {
      target: (input) => teamRefTarget(input["team"]),
      footerField: descriptionFooter,
      issueAction: () => "created",
    },
  ],
  [
    "UpdateIssue",
    {
      target: (input) =>
        input["team"] === undefined
          ? issueTarget(idRef.safeParse(input["issue"]).data?.id)
          : teamRefTarget(input["team"]),
      issueAction: () => "changed",
    },
  ],
  [
    "PostComment",
    {
      target: (input) => {
        const target = commentTarget.safeParse(input["target"]).data;
        if (!target) return { kind: "none" };
        return NEW_THREAD_PARENTS.has(target.type)
          ? { kind: "newThread" }
          : { kind: "unknown", value: `${target.type} ${target.id}` };
      },
      footerField: () => "body",
    },
  ],
]);

export const LINEAR_GITHUB_TOOLS = [
  "BulkUpdateIssue",
  "CreateComment",
  "EditComment",
  "EditPullRequestComment",
  "SubmitPullRequestReview",
  "save_diff_comment",
] as const;
