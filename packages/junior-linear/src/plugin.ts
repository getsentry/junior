import {
  defineJuniorPlugin,
  type AfterMcpToolHookContext,
  type GuardianContext,
  type GuardianResult,
  type PluginRegistration,
  type AnnotatedObject,
} from "@sentry/junior-plugin-api";
import {
  LINEAR_ISSUE_EVENTS,
  LINEAR_ISSUE_MATCH_FIELDS,
} from "./events/issue.js";
import { linearInboxSubjectKinds } from "./inbox-subjects.js";
import { linearSavedIssue, readLinearIssue } from "./issue-card.js";
import { linearIssueLinks } from "./links/issues.js";
import { readLinearResult } from "./mcp-result.js";
import { createLinearWebhookRoute } from "./webhooks/handler.js";
import { linearWebhookSecret } from "./webhooks/secret.js";
import * as z from "zod";

/**
 * Read-only Linear MCP tools. The optional service account may call them, and
 * Guardian skips their review.
 */
const LINEAR_READ_TOOLS = [
  "extract_images",
  "get_attachment",
  "get_document",
  "get_issue",
  "get_issue_status",
  "get_milestone",
  "get_project",
  "get_team",
  "get_user",
  "list_comments",
  "list_cycles",
  "list_documents",
  "list_issue_labels",
  "list_issue_statuses",
  "list_issues",
  "list_milestones",
  "list_project_labels",
  "list_projects",
  "list_teams",
  "list_users",
  "search_documentation",
] as const;

/** Link created and updated Linear issues to the current Junior conversation. */
async function annotateSavedIssue(
  ctx: AfterMcpToolHookContext,
): Promise<{ objectAnnotations: AnnotatedObject[] } | void> {
  if (ctx.tool.name !== "save_issue") {
    return;
  }
  if (!ctx.annotations) {
    return;
  }
  const result = readLinearIssue(ctx.result);
  if (!result.success) {
    ctx.log.warn("linear.issue_annotation.skipped", {
      "app.reason": "unexpected_save_response",
    });
    return;
  }
  return {
    objectAnnotations: [
      {
        // save_issue changes the issue that `id` names, else creates one.
        action: ctx.tool.arguments["id"] === undefined ? "created" : "changed",
        ...linearSavedIssue(result.data),
      },
    ],
  };
}

/**
 * Tell the current Guardian, which reads no call target, which teams sync to
 * public repositories.
 */
function publicTeamsReviewContext(keys: string[]): string | undefined {
  if (keys.length === 0) return undefined;
  const list =
    keys.length === 1
      ? keys[0]
      : `${keys.slice(0, -1).join(", ")} and ${keys.at(-1)}`;
  return `Issues in the Linear ${keys.length === 1 ? "team" : "teams"} ${list} sync to public GitHub repositories. Other teams are internal.`;
}

/** Install options for the Linear plugin. */
export interface LinearPluginOptions {
  /**
   * Exact keys of the Linear teams whose issues sync to public GitHub
   * repositories, such as `["SDK", "DOCS"]`. Guardian counts a write to
   * these teams as one the world can read. Other team keys are internal.
   */
  publicTeams?: readonly string[];
  /**
   * Facts for action review about where Linear writes go. For example, say
   * which teams sync issues to public GitHub repositories. Only Guardian reads
   * it.
   */
  reviewContext?: string;
}

const TEAM_KEY = /^[A-Z][A-Z0-9]*$/;
const ISSUE_KEY = /^([A-Z][A-Z0-9]*)-\d+$/;

/**
 * What one Linear MCP write names: the `team` of a new issue, or the issue
 * of an edit or comment. Undefined for a call that is not a write. The team
 * is set only when the input names it by its exact key, such as `team: "PY"`
 * or the issue `PY-12`. A team name or a UUID leaves it to `teamKey`.
 */
function writeTeam(
  tool: string,
  input: Record<string, unknown>,
): { named: string; key?: string } | undefined {
  if (tool !== "save_issue" && tool !== "save_comment") return undefined;
  const issue = tool === "save_comment" ? input["issueId"] : input["id"];
  const team = tool === "save_issue" ? input["team"] : undefined;
  // A named team is where the issue lands, also when the call moves it.
  const named =
    typeof team === "string" && team
      ? team
      : typeof issue === "string" && issue
        ? issue
        : undefined;
  if (!named) return undefined;
  const key =
    named === team ? TEAM_KEY.exec(named)?.[0] : ISSUE_KEY.exec(named)?.[1];
  return key ? { named, key } : { named };
}

const teamSchema = z.object({ key: z.string().regex(TEAM_KEY) });
const teamResultSchema = z.union([
  teamSchema,
  z.object({ team: teamSchema }).transform(({ team }) => team),
]);

/**
 * The key of the team that a `save_issue` names by name or UUID, as the
 * person's own Linear login resolves it. Linear resolves the write the same
 * way. Undefined when they have no login or Linear finds no team.
 */
async function teamKey(
  named: string,
  ctx: GuardianContext,
): Promise<string | undefined> {
  const result = await ctx.viewerMcp.callTool({
    name: "get_team",
    arguments: { query: named },
  });
  if (result.status !== "success") return undefined;
  return readLinearResult(result, teamResultSchema).data?.key;
}

/**
 * A write gets the audience of the team that it lands on. A team that
 * Linear cannot name, or no team, could be any team, so it counts as
 * `world`.
 */
async function writeGuardian(
  tool: "save_issue" | "save_comment",
  input: Record<string, unknown>,
  publicTeams: ReadonlySet<string>,
  ctx: GuardianContext,
): Promise<GuardianResult> {
  const team = writeTeam(tool, input);
  if (!team) return { target: "Linear", audience: "world" };
  const key =
    team.key ??
    (tool === "save_issue" && team.named === input["team"]
      ? await teamKey(team.named, ctx)
      : undefined);
  return key
    ? {
        target: `Linear team ${key}`,
        audience: publicTeams.has(key) ? "world" : "internal",
      }
    : { target: `Linear ${team.named}`, audience: "world" };
}

/** Register Linear's hosted MCP provider and conversation-link side effects. */
export function linearPlugin(
  options: LinearPluginOptions = {},
): PluginRegistration {
  const publicTeams = new Set(options.publicTeams);
  const reviewContext =
    options.reviewContext ?? publicTeamsReviewContext([...publicTeams]);
  return defineJuniorPlugin({
    packageName: "@sentry/junior-linear",
    events: {
      resourceTypes: [
        {
          type: "issue",
          supportedEvents: [...LINEAR_ISSUE_EVENTS],
          suggestedEvents: [...LINEAR_ISSUE_EVENTS],
          matchFields: LINEAR_ISSUE_MATCH_FIELDS,
        },
        {
          type: "team",
          supportedEvents: [...LINEAR_ISSUE_EVENTS],
          suggestedEvents: [...LINEAR_ISSUE_EVENTS],
          matchFields: LINEAR_ISSUE_MATCH_FIELDS,
        },
      ],
      // An issue carries its title and description, and a team can be
      // private. So a trigger with no identifier must name its team or one
      // issue.
      events: Object.fromEntries(
        LINEAR_ISSUE_EVENTS.map((eventType) => [
          eventType,
          { reach: { anyOf: ["teamKey", "issueIdentifier"] } },
        ]),
      ),
      isEnabled: () => Boolean(linearWebhookSecret()),
      normalizeIdentifier: (identifier) => identifier.toUpperCase(),
    },
    objectLinks: [linearIssueLinks],
    manifest: {
      // Optional shared read account. It has no effect until an admin
      // connects it on the dashboard Admin page.
      accounts: {
        serviceAccount: { tools: [...LINEAR_READ_TOOLS] },
      },
      configKeys: ["team", "project"],
      description:
        "Linear issue tracking via hosted MCP server and issue webhooks",
      displayName: "Linear",
      envVars: {
        LINEAR_WEBHOOK_SECRET: {},
      },
      mcp: {
        transport: "http",
        url: "https://mcp.linear.app/mcp",
        // Issue link cards read the issue as the viewer. Guardian reads
        // the team that a write names.
        viewerTools: ["get_issue", "get_team"],
        guardian: { skipReview: [...LINEAR_READ_TOOLS] },
      },
      name: "linear",
      ...(reviewContext ? { reviewContext } : undefined),
    },
    inboxSubjects: linearInboxSubjectKinds,
    hooks: {
      afterMcpTool: annotateSavedIssue,
      guardian: {
        tools: {
          save_issue: async (input, ctx) =>
            await writeGuardian("save_issue", input, publicTeams, ctx),
          save_comment: async (input, ctx) =>
            await writeGuardian("save_comment", input, publicTeams, ctx),
        },
      },
      routes(ctx) {
        return [
          createLinearWebhookRoute({
            events: ctx.events,
            webhookSecret: linearWebhookSecret,
          }),
        ];
      },
    },
  });
}
