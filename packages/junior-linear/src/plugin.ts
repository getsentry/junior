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
        action: ctx.tool.arguments["id"] === undefined ? "created" : "changed",
        ...linearSavedIssue(result.data),
      },
    ],
  };
}

function publicTeamsReviewContext(keys: string[]): string | undefined {
  if (keys.length === 0) return undefined;
  const list =
    keys.length === 1
      ? keys[0]
      : `${keys.slice(0, -1).join(", ")} and ${keys.at(-1)}`;
  return `Issues in the Linear ${keys.length === 1 ? "team" : "teams"} ${list} sync to public GitHub repositories. Other teams are internal.`;
}

export interface LinearPluginOptions {
  publicTeams?: readonly string[];
  reviewContext?: string;
}

const TEAM_KEY = /^[A-Z][A-Z0-9]*$/;

function writeTeam(
  tool: string,
  input: Record<string, unknown>,
): { named: string; key?: string; uuid?: true } | undefined {
  if (tool !== "save_issue" && tool !== "save_comment") return undefined;
  const issue = tool === "save_comment" ? input["issueId"] : input["id"];
  const team = tool === "save_issue" ? input["team"] : undefined;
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
