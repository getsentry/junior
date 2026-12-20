import type {
  ObjectAnnotation,
  ObjectLinkContext,
  PluginObjectLinkDefinition,
  PluginViewerMcpToolResult,
} from "@sentry/junior-plugin-api";
import { LINEAR_SUBJECT_KINDS } from "../inbox-subjects.js";
import {
  isLinearIssueIdentifier,
  linearIssueAnnotation,
  readLinearIssue,
  type LinearIssue,
} from "../issue-card.js";

const ISSUE_READ_TTL_MS = 30_000;
const ISSUE_CARD_FIELDS = {
  url: true,
  identifier: true,
  title: true,
  description: true,
  status: true,
  priority: true,
  assignee: true,
  project: true,
  cycle: true,
  labels: true,
  dueDate: true,
  updatedAt: true,
} as const;

const ISSUE_READS = [
  { name: "get_issue", arguments: (id: string) => ({ id }) },
  {
    name: "RetrieveEntities",
    arguments: (id: string) => ({
      entities: [{ type: "Issue", id }],
      selectByType: { Issue: ISSUE_CARD_FIELDS },
    }),
  },
] as const;

export const LINEAR_ISSUE_READ_TOOLS = ISSUE_READS.map(({ name }) => name);

interface IssueLink {
  identifier: string;
  workspace: string;
}

function issueLink(url: URL): IssueLink | undefined {
  const [workspace, kind, identifier] = url.pathname.split("/").slice(1);
  if (!workspace || kind !== "issue" || !identifier) return undefined;
  if (!isLinearIssueIdentifier(identifier)) return undefined;
  return {
    identifier: identifier.toUpperCase(),
    workspace: workspace.toLowerCase(),
  };
}

function issueWorkspace(issue: LinearIssue): string | undefined {
  return URL.parse(issue.url)?.pathname.split("/")[1]?.toLowerCase();
}

function missingViewerTool(error: unknown): boolean {
  return error instanceof Error && error.message.endsWith(" is not read-only");
}

async function callIssueRead(
  ctx: ObjectLinkContext,
  identifier: string,
): Promise<PluginViewerMcpToolResult> {
  const [read, fallback] = ISSUE_READS;
  try {
    return await ctx.viewerMcp.callTool({
      name: read.name,
      arguments: read.arguments(identifier),
    });
  } catch (error) {
    if (!missingViewerTool(error)) throw error;
    return await ctx.viewerMcp.callTool({
      name: fallback.name,
      arguments: fallback.arguments(identifier),
    });
  }
}

async function fetchIssue(
  ctx: ObjectLinkContext,
  link: IssueLink,
): Promise<LinearIssue | null> {
  const result = await callIssueRead(ctx, link.identifier);
  if (result.status !== "success") return null;
  const issue = readLinearIssue(result).data;
  if (!issue || issueWorkspace(issue) !== link.workspace) return null;
  if (issue.identifier !== link.identifier && !issue.uuid) return null;
  if (issue.uuid) await rekeyTickets(ctx, link, issue.uuid);
  return issue;
}

async function rekeyTickets(
  ctx: ObjectLinkContext,
  link: IssueLink,
  uuid: string,
): Promise<void> {
  try {
    await ctx.replaceSubjectId({
      kind: LINEAR_SUBJECT_KINDS.issue,
      from: link.identifier,
      to: uuid,
      urlPrefix: `https://linear.app/${link.workspace}/`,
    });
  } catch (error) {
    ctx.log.error("linear.issue_subject.rekey_failed", {}, error);
  }
}

async function readViewerIssue(
  ctx: ObjectLinkContext,
  url: URL,
): Promise<LinearIssue | undefined> {
  const link = issueLink(url);
  if (!link) return undefined;
  const issue = await ctx.cache.getOrLoad(
    `issue:${ctx.viewer.id}:${link.workspace}:${link.identifier}`,
    async () => ({
      value: await fetchIssue(ctx, link),
      ttlMs: ISSUE_READ_TTL_MS,
    }),
  );
  return issue ?? undefined;
}

async function canViewLinearIssue(
  ctx: ObjectLinkContext,
  url: URL,
): Promise<boolean> {
  return !!(await readViewerIssue(ctx, url));
}

async function resolveLinearIssue(
  ctx: ObjectLinkContext,
  url: URL,
): Promise<ObjectAnnotation | undefined> {
  const issue = await readViewerIssue(ctx, url);
  return issue ? linearIssueAnnotation(issue) : undefined;
}

export const linearIssueLinks: PluginObjectLinkDefinition = {
  cacheCards: true,
  filters: [
    { host: "linear.app", pathPattern: "/*/issue/*" },
    { host: "linear.app", pathPattern: "/*/issue/*/*" },
  ],
  canView: canViewLinearIssue,
  label: (url) => issueLink(url)?.identifier,
  objectTypes: ["task"],
  resolve: resolveLinearIssue,
};
