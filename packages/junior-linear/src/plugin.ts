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
import {
  issueTeam,
  rememberTeams,
  teamKeyById,
  teamKeyByName,
} from "./teams.js";
import { createLinearWebhookRoute } from "./webhooks/handler.js";
import { linearWebhookSecret } from "./webhooks/secret.js";
import {
  LINEAR_GITHUB_TOOLS,
  LINEAR_WRITE_TOOLS,
  type LinearWriteTarget,
} from "./write-tools.js";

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
  return `Issues in the Linear ${keys.length === 1 ? "team" : "teams"} ${list} sync to public GitHub repositories: their titles, their descriptions, and the replies in their synced comment thread. The rest of Linear is internal.`;
}

export interface LinearPluginOptions {
  publicTeams?: readonly string[];
  reviewContext?: string;
}

const TEAM_TARGETS: ReadonlySet<LinearWriteTarget["kind"]> = new Set([
  "teamName",
  "teamId",
  "issueId",
]);

async function writeTeam(
  target: LinearWriteTarget,
  cache: PluginCache,
): Promise<string | undefined> {
  if (target.kind === "teamKey") return target.value;
  if (target.kind === "teamName") {
    return await teamKeyByName(cache, target.value);
  }
  if (target.kind === "teamId") return await teamKeyById(cache, target.value);
  if (target.kind === "issueId") return await issueTeam(cache, target.value);
  return undefined;
}

async function writeGuardian(
  target: LinearWriteTarget,
  publicTeams: ReadonlySet<string>,
  cache: PluginCache,
): Promise<GuardianResult> {
  if (target.kind === "newThread") {
    return {
      target: "a new comment thread in Linear, which does not sync to GitHub",
      audience: "internal",
    };
  }
  const key = await writeTeam(target, cache);
  if (key) {
    return {
      target: `Linear team ${key}`,
      audience: publicTeams.has(key) ? "world" : "internal",
    };
  }
  return {
    target: target.kind === "none" ? "Linear" : `Linear ${target.value}`,
    audience:
      TEAM_TARGETS.has(target.kind) && publicTeams.size === 0
        ? "internal"
        : "world",
  };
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
          tools: [...LINEAR_WRITE_TOOLS.keys()],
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
        trustReadOnlyHints: true,
        guardian: { audience: "internal" },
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
        tools: {
          ...Object.fromEntries(
            LINEAR_GITHUB_TOOLS.map((name) => [
              name,
              async (): Promise<GuardianResult> => ({
                target: "Linear",
                audience: "world",
              }),
            ]),
          ),
          ...Object.fromEntries(
            [...LINEAR_WRITE_TOOLS].map(([name, tool]) => [
              name,
              async (input: Record<string, unknown>, ctx: GuardianContext) =>
                await writeGuardian(tool.target(input), publicTeams, ctx.cache),
            ]),
          ),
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
