import {
  defineJuniorPlugin,
  type AfterMcpToolHookContext,
  type GuardianResult,
  type PluginCache,
  type PluginRegistration,
  type AnnotatedObject,
} from "@sentry/junior-plugin-api";
import {
  LINEAR_ISSUE_EVENTS,
  LINEAR_ISSUE_MATCH_FIELDS,
} from "./events/issue.js";
import { linearInboxSubjectKinds } from "./inbox-subjects.js";
import { linearSavedIssue, readLinearIssue } from "./issue-card.js";
import {
  isLinearUuid,
  issueTeam,
  LINEAR_ISSUE_KEY,
  rememberIssueTeam,
} from "./issue-team.js";
import { linearIssueLinks } from "./links/issues.js";
import { addRequestFooter } from "./request-footer.js";
import { createLinearWebhookRoute } from "./webhooks/handler.js";
import { linearWebhookSecret } from "./webhooks/secret.js";

/** Read-only Linear MCP tools that the optional service account may call. */
const LINEAR_SERVICE_ACCOUNT_READ_TOOLS = [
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

/**
 * Read-only Linear MCP tools, whose calls skip Guardian review. `whoami` stays
 * reviewed: Linear marks it as not read-only.
 */
const LINEAR_READ_TOOLS = [
  ...LINEAR_SERVICE_ACCOUNT_READ_TOOLS,
  "get_agent_skill",
  "get_diff",
  "get_diff_threads",
  "get_initiative",
  "get_notifications",
  "get_release",
  "get_release_note",
  "get_status_updates",
  "get_template",
  "get_triage_responsibility",
  "get_workspace",
  "list_agent_skills",
  "list_custom_views",
  "list_customer_needs",
  "list_customers",
  "list_diffs",
  "list_initiative_labels",
  "list_initiatives",
  "list_release_notes",
  "list_release_pipelines",
  "list_releases",
  "list_templates",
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

/** Tell Guardian which teams sync to public repositories. */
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

/**
 * What one Linear MCP write names: the `team` of a new issue, or the issue
 * of an edit or comment. Undefined for a call that is not a write. The team
 * is set only when the input names it by its exact key, such as `team: "PY"`
 * or the issue `PY-12`. A team name or a UUID leaves it unknown. `uuid` is
 * set when the input names the issue by its UUID.
 */
function writeTeam(
  tool: string,
  input: Record<string, unknown>,
): { named: string; key?: string; uuid?: true } | undefined {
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
  if (named === team) {
    const key = TEAM_KEY.exec(named)?.[0];
    return key ? { named, key } : { named };
  }
  const key = LINEAR_ISSUE_KEY.exec(named)?.[1];
  if (key) return { named, key };
  return isLinearUuid(named) ? { named, uuid: true } : { named };
}

/**
 * A write named by an exact team key gets that team's audience. An issue
 * UUID gets the team that Junior last read for that issue. A team name, an
 * unread UUID, or no team could be any team, so it counts as `world`.
 */
async function writeGuardian(
  tool: "save_issue" | "save_comment",
  input: Record<string, unknown>,
  publicTeams: ReadonlySet<string>,
  cache: PluginCache,
): Promise<GuardianResult> {
  const team = writeTeam(tool, input);
  if (!team) return { target: "Linear", audience: "world" };
  const key =
    team.key ?? (team.uuid ? await issueTeam(cache, team.named) : undefined);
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
      // Optional shared account. It has no effect until an admin connects
      // it on the dashboard Admin page. It can read, and save issues and
      // comments, so scheduled automations work without a person's Linear
      // login. Every other write, such as projects, documents, and
      // deletes, stays per-user.
      accounts: {
        serviceAccount: {
          tools: [
            ...LINEAR_SERVICE_ACCOUNT_READ_TOOLS,
            "save_issue",
            "save_comment",
          ],
        },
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
        // Issue link cards read the issue as the viewer.
        viewerTools: ["get_issue"],
        guardian: { skipReview: [...LINEAR_READ_TOOLS] },
      },
      name: "linear",
      ...(reviewContext ? { reviewContext } : undefined),
    },
    inboxSubjects: linearInboxSubjectKinds,
    hooks: {
      beforeMcpTool: addRequestFooter,
      async afterMcpTool(ctx) {
        await rememberIssueTeam(ctx);
        return await annotateSavedIssue(ctx);
      },
      guardian: {
        tools: {
          save_issue: async (input, ctx) =>
            await writeGuardian("save_issue", input, publicTeams, ctx.cache),
          save_comment: async (input, ctx) =>
            await writeGuardian("save_comment", input, publicTeams, ctx.cache),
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
