import { createHash } from "node:crypto";
import type { PluginLogger } from "@sentry/junior-plugin-api";
import * as z from "zod";
import { issueInstallationToken } from "../credential-support.js";
import { PULL_REQUEST_CHECK_WARNINGS } from "../graphql-documents.js";
import { logFailOpenFailure } from "./fail-open-log.js";
import { githubGraphqlRequest } from "./graphql-request.js";
import type { GitHubInstallationEnv } from "./installation-requests.js";
import { oneLineLabel } from "./one-line-label.js";

const MAX_CHECK_PAGES = 10;
const MAX_LISTED_WARNINGS = 20;
const WORKFLOW_ANNOTATION_PATH = ".github";

export interface GitHubCheckWarning {
  check: string;
  line: number;
  message: string;
  path: string;
  title: string;
}

const checkRunSchema = z.object({
  annotations: z
    .object({
      nodes: z
        .array(
          z
            .object({
              annotationLevel: z.string().nullable(),
              location: z.object({ start: z.object({ line: z.number() }) }),
              message: z.string(),
              path: z.string(),
              title: z.string().nullable(),
            })
            .nullable(),
        )
        .nullable(),
    })
    .nullish(),
  name: z.string().optional(),
});

const responseSchema = z.object({
  data: z.object({
    repository: z.object({
      pullRequest: z.object({
        commits: z.object({
          nodes: z.array(
            z.object({
              commit: z.object({
                oid: z.string(),
                statusCheckRollup: z
                  .object({
                    contexts: z.object({
                      nodes: z.array(checkRunSchema.nullable()),
                      pageInfo: z.object({
                        endCursor: z.string().nullable(),
                        hasNextPage: z.boolean(),
                      }),
                    }),
                  })
                  .nullable(),
              }),
            }),
          ),
        }),
      }),
    }),
  }),
});

function fileWarnings(
  checkRun: z.output<typeof checkRunSchema> | null,
): GitHubCheckWarning[] {
  return (checkRun?.annotations?.nodes ?? []).flatMap((annotation) =>
    annotation?.annotationLevel === "WARNING" &&
    annotation.path !== WORKFLOW_ANNOTATION_PATH
      ? [
          {
            check: checkRun?.name ?? "",
            line: annotation.location.start.line,
            message: annotation.message,
            path: annotation.path,
            title: annotation.title ?? "",
          },
        ]
      : [],
  );
}

export async function loadCheckWarnings(args: {
  env: GitHubInstallationEnv;
  headSha: string;
  log: Pick<PluginLogger, "error" | "warn">;
  name: string;
  number: number;
  owner: string;
}): Promise<GitHubCheckWarning[] | undefined> {
  const { headSha, name, number, owner } = args;
  try {
    const { token } = await issueInstallationToken({
      ...args.env,
      permissions: { checks: "read", pull_requests: "read" },
      repositories: [name],
    });
    const warnings: GitHubCheckWarning[] = [];
    let after: string | null = null;
    for (let page = 0; page < MAX_CHECK_PAGES; page += 1) {
      const response = responseSchema.parse(
        // oxlint-disable-next-line no-await-in-loop -- Each page needs the cursor of the page before it.
        await githubGraphqlRequest({
          body: {
            ...PULL_REQUEST_CHECK_WARNINGS,
            variables: { after, name, number, owner },
          },
          token,
        }),
      );
      const commit =
        response.data.repository.pullRequest.commits.nodes[0]?.commit;
      if (commit?.oid !== headSha) return undefined;
      const contexts = commit.statusCheckRollup?.contexts;
      warnings.push(...(contexts?.nodes ?? []).flatMap(fileWarnings));
      if (!contexts?.pageInfo.hasNextPage) break;
      after = contexts.pageInfo.endCursor;
    }
    return warnings.length > 0 ? warnings : undefined;
  } catch (error) {
    logFailOpenFailure(args.log, "GitHub check warnings load failed", error, {
      pullRequest: number,
      repository: `${owner}/${name}`,
    });
    return undefined;
  }
}

export function checkWarningsKey(warnings: GitHubCheckWarning[]): string {
  const findings = warnings.map(({ check, message, path, title }) =>
    JSON.stringify([check, path, title, message]),
  );
  return createHash("sha256")
    .update([...new Set(findings)].sort().join("\n"))
    .digest("hex")
    .slice(0, 32);
}

export function checkWarningsText(warnings: GitHubCheckWarning[]): string {
  const hidden = warnings.length - MAX_LISTED_WARNINGS;
  return [
    "Check warnings:",
    ...warnings.slice(0, MAX_LISTED_WARNINGS).map((warning) => {
      const line = warning.line > 0 ? `:${warning.line}` : "";
      const title = oneLineLabel(warning.title);
      return `- ${warning.path}${line} (${oneLineLabel(warning.check)}): ${title ? `${title}: ` : ""}${oneLineLabel(warning.message, 300)}`;
    }),
    ...(hidden > 0 ? [`- ${hidden} more on the pull request`] : []),
  ].join("\n");
}
