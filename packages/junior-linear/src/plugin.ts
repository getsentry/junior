import {
  defineJuniorPlugin,
  type AfterMcpToolHookContext,
  type GuardianContext,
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
import { LINEAR_ISSUE_READ_TOOLS, linearIssueLinks } from "./links/issues.js";
import { addRequestFooter } from "./request-footer.js";
import { issueTeam, rememberTeams, teamKeyById } from "./teams.js";
import { createLinearWebhookRoute } from "./webhooks/handler.js";
import { linearWebhookSecret } from "./webhooks/secret.js";
import { LINEAR_WRITE_TOOLS, type LinearWriteTarget } from "./write-tools.js";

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
  "DescribeEntityTypes",
  "ExtractImages",
  "GetCurrentUser",
  "ListCycles",
  "ListDocuments",
  "ListIssueLabels",
  "ListIssues",
  "ListProjectLabels",
  "ListProjects",
  "ListTeamMembers",
  "ListTeams",
  "ListUsers",
  "ReadFile",
  "ReadSkillGuide",
  "RetrieveEntities",
  "SearchDocumentation",
  "SearchEntities",
  "ViewImage",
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
  "AggregateProjects",
  "CheckTriageResponsibility",
  "GetProjectUpdateDraft",
  "GetRiskAssessment",
  "ListAutomationRepositories",
  "ListAutomations",
  "ListDocumentTemplates",
  "ListEligibleTeamsForSkillSharing",
  "ListInboxNotifications",
  "ListInitiativeLabels",
  "ListIssueTemplates",
  "ListIssueViews",
  "ListProjectTemplates",
  "ListProjectUpdates",
  "ListProjectViews",
  "ListReviewCriteria",
  "ListTeamResources",
  "ListUserSkills",
  "ListWorkspaceResources",
  "QueryIssueActivity",
  "QueryProjectActivity",
  "SuggestDocumentProperties",
  "SuggestIconProperties",
  "SuggestIssueProperties",
  "SuggestProjectProperties",
] as const;

async function annotateSavedIssue(
  ctx: AfterMcpToolHookContext,
): Promise<{ objectAnnotations: AnnotatedObject[] } | void> {
  const action = LINEAR_WRITE_TOOLS.get(ctx.tool.name)?.issueAction?.(
    ctx.tool.arguments,
  );
  if (!action || !ctx.annotations) {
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
        action,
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

async function writeTeam(
  target: LinearWriteTarget,
  cache: PluginCache,
): Promise<string | undefined> {
  if (target.kind === "teamKey") return target.key;
  if (target.kind === "teamId") return await teamKeyById(cache, target.id);
  if (target.kind === "issueId") return await issueTeam(cache, target.id);
  return undefined;
}

async function writeGuardian(
  target: LinearWriteTarget,
  publicTeams: ReadonlySet<string>,
  cache: PluginCache,
): Promise<GuardianResult> {
  const key = await writeTeam(target, cache);
  if (key) {
    return {
      target: `Linear team ${key}`,
      audience: publicTeams.has(key) ? "world" : "internal",
    };
  }
  const named =
    target.kind === "named"
      ? target.named
      : target.kind === "teamId" || target.kind === "issueId"
        ? target.id
        : undefined;
  return { target: named ? `Linear ${named}` : "Linear", audience: "world" };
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
            ...LINEAR_WRITE_TOOLS.keys(),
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
        viewerTools: [...LINEAR_ISSUE_READ_TOOLS],
        guardian: { skipReview: [...LINEAR_READ_TOOLS] },
      },
      name: "linear",
      ...(reviewContext ? { reviewContext } : undefined),
    },
    inboxSubjects: linearInboxSubjectKinds,
    hooks: {
      beforeMcpTool: addRequestFooter,
      async afterMcpTool(ctx) {
        await rememberTeams(ctx);
        return await annotateSavedIssue(ctx);
      },
      guardian: {
        tools: Object.fromEntries(
          [...LINEAR_WRITE_TOOLS].map(([name, tool]) => [
            name,
            async (input: Record<string, unknown>, ctx: GuardianContext) =>
              await writeGuardian(tool.target(input), publicTeams, ctx.cache),
          ]),
        ),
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
