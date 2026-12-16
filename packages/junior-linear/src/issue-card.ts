import type {
  ObjectAnnotation,
  PluginMcpContent,
  SavedObjectAnnotation,
} from "@sentry/junior-plugin-api";
import * as z from "zod";
import { LINEAR_SUBJECT_KINDS } from "./inbox-subjects.js";

const namedFact = z
  .union([z.string(), z.object({ name: z.string() })])
  .nullish();
const short = (value: string | undefined) => {
  const text = value?.trim();
  return text ? (text.length > 64 ? `${text.slice(0, 63)}…` : text) : undefined;
};
const factName = (value: z.output<typeof namedFact>) =>
  short(typeof value === "string" ? value : value?.name);

const issueIdentifier = z
  .string()
  .trim()
  .regex(/^[a-z][a-z0-9]*-\d+$/i);
const issueSchema = z
  .object({
    identifier: issueIdentifier.optional(),
    id: z.string().optional(),
    uuid: z.uuid().optional(),
    url: z.url(),
    title: z.string().optional(),
    description: z.string().nullish(),
    status: z.string().optional(),
    assignee: namedFact,
    priority: z
      .union([z.string(), z.number(), z.object({ name: z.string() })])
      .nullish(),
    project: namedFact,
    cycle: namedFact,
    labels: z.array(namedFact).nullish(),
    dueDate: z.iso.date().nullish(),
    updatedAt: z.iso.datetime({ offset: true }).nullish(),
  })
  .transform((issue, ctx) => {
    const identifier = issueIdentifier.safeParse(issue.identifier ?? issue.id);
    if (!identifier.success) {
      ctx.addIssue({ code: "custom", message: "Missing issue identifier" });
      return z.NEVER;
    }
    return { ...issue, identifier: identifier.data.toUpperCase() };
  });

const issueResultSchema = z.union([
  issueSchema,
  z.object({ issue: issueSchema }).transform(({ issue }) => issue),
]);

export type LinearIssue = z.output<typeof issueSchema>;

export function isLinearIssueIdentifier(value: string): boolean {
  return issueIdentifier.safeParse(value).success;
}

export function readLinearIssue(result: {
  content?: PluginMcpContent[] | undefined;
  structuredContent?: unknown;
}) {
  return readLinearResult(result, issueResultSchema);
}

export function readLinearResult<T extends z.ZodType>(
  result: {
    content?: PluginMcpContent[] | undefined;
    structuredContent?: unknown;
  },
  schema: T,
): z.ZodSafeParseResult<z.output<T>> {
  if (result.structuredContent !== undefined) {
    return schema.safeParse(result.structuredContent);
  }
  for (const part of result.content ?? []) {
    if (part.type !== "text") continue;
    let value: unknown;
    try {
      value = JSON.parse(part.text);
    } catch (error) {
      if (error instanceof SyntaxError) continue;
      throw error;
    }
    const parsed = schema.safeParse(value);
    if (parsed.success) return parsed;
  }
  return schema.safeParse(undefined);
}

export function linearSavedIssue(issue: LinearIssue): SavedObjectAnnotation {
  const identifier = issue.identifier;
  return {
    kind: "object",
    objectType: "task",
    key: identifier,
    subject: { id: issue.uuid ?? identifier, kind: LINEAR_SUBJECT_KINDS.issue },
    title: (issue.title || identifier).slice(0, 512),
    url: issue.url,
  };
}

export function linearIssueAnnotation(issue: LinearIssue): ObjectAnnotation {
  const identifier = issue.identifier;
  return {
    ...linearSavedIssue(issue),
    label: identifier,
    description: issue.description?.slice(0, 4000),
    status: issue.status,
    displayType: "Issue",
    sourceUpdatedAt: issue.updatedAt ?? undefined,
    facts: {
      type: "task",
      assignees:
        issue.assignee === undefined
          ? undefined
          : factName(issue.assignee)
            ? [factName(issue.assignee)!]
            : [],
      priority:
        typeof issue.priority === "number"
          ? ["No priority", "Urgent", "High", "Medium", "Low"][issue.priority]
          : factName(issue.priority),
      project: factName(issue.project),
      cycle: factName(issue.cycle),
      dueDate: issue.dueDate ?? undefined,
      labels: issue.labels
        ?.slice(0, 5)
        .map((label) => factName(label)!)
        .filter(Boolean),
    },
  };
}
