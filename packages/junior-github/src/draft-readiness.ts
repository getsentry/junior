import ignore from "ignore";
import * as z from "zod";
import { PULL_REQUEST_DRAFT_READINESS } from "./graphql-documents.js";
import {
  type GitHubRead,
  requiredChecksSchema,
} from "./pull-request-review-again.js";

interface CodeOwnersRule {
  matches(path: string): boolean;
  owners: string[];
}

function parseCodeOwners(text: string): CodeOwnersRule[] {
  const rules: CodeOwnersRule[] = [];
  for (const line of text.split(/\r?\n/)) {
    const [pattern, ...tokens] = line.trim().split(/\s+/);
    if (!pattern || pattern.startsWith("#")) continue;
    const comment = tokens.findIndex((token) => token.startsWith("#"));
    const matcher = ignore().add(pattern);
    rules.push({
      matches: (path) => matcher.ignores(path),
      owners: comment === -1 ? tokens : tokens.slice(0, comment),
    });
  }
  return rules;
}

function codeOwnersOf(rules: CodeOwnersRule[], paths: string[]): string[] {
  const owners = new Set<string>();
  for (const path of paths) {
    let last: CodeOwnersRule | undefined;
    for (const rule of rules) if (rule.matches(path)) last = rule;
    for (const owner of last?.owners ?? []) owners.add(owner);
  }
  return [...owners].sort();
}

const CODE_OWNERS_PATHS = {
  githubExpression: ".github/CODEOWNERS",
  rootExpression: "CODEOWNERS",
  docsExpression: "docs/CODEOWNERS",
} as const;

const blobSchema = z.object({ text: z.string().nullish() }).nullable();
const responseSchema = z.object({
  data: z.object({
    repository: z.object({
      github: blobSchema,
      root: blobSchema,
      docs: blobSchema,
      agents: blobSchema,
      pullRequest: requiredChecksSchema.extend({
        id: z.string(),
        files: z
          .object({
            nodes: z.array(z.object({ path: z.string() })),
            pageInfo: z.object({
              endCursor: z.string().nullable(),
              hasNextPage: z.boolean(),
            }),
          })
          .nullable(),
      }),
    }),
  }),
});

export async function readDraftReadiness(
  read: GitHubRead,
  repo: { name: string; owner: string },
  pullRequest: { base: string; number: number },
): Promise<{
  agentsMd?: string;
  checks: z.output<typeof requiredChecksSchema>;
  codeOwners: string[];
  id: string;
}> {
  const expressions = Object.fromEntries(
    Object.entries({ ...CODE_OWNERS_PATHS, agentsExpression: "AGENTS.md" }).map(
      ([key, path]) => [key, `${pullRequest.base}:${path}`],
    ),
  );
  const paths: string[] = [];
  let codeOwners: string | undefined;
  let agentsMd: string | undefined;
  let checks: z.output<typeof requiredChecksSchema> | undefined;
  let id = "";
  let after: string | null = null;
  do {
    // oxlint-disable-next-line no-await-in-loop -- Each page needs the cursor from the page before.
    const response = await read({
      operation: "github.pull.draft_readiness.get",
      path: "/graphql",
      body: {
        ...PULL_REQUEST_DRAFT_READINESS,
        variables: {
          ...expressions,
          after,
          name: repo.name,
          number: pullRequest.number,
          owner: repo.owner,
        },
      },
    });
    const repository = responseSchema.parse(response).data.repository;
    id = repository.pullRequest.id;
    checks ??= repository.pullRequest;
    codeOwners ??=
      repository.github?.text ??
      repository.root?.text ??
      repository.docs?.text ??
      undefined;
    agentsMd ??= repository.agents?.text ?? undefined;
    const files = repository.pullRequest.files;
    if (!files) {
      if (codeOwners) {
        throw new Error(
          "GitHub did not list the changed files of the pull request",
        );
      }
      break;
    }
    paths.push(...files.nodes.map((file) => file.path));
    after = files.pageInfo.hasNextPage ? files.pageInfo.endCursor : null;
  } while (after);
  return {
    ...(agentsMd ? { agentsMd } : undefined),
    checks,
    codeOwners: codeOwners
      ? codeOwnersOf(parseCodeOwners(codeOwners), paths)
      : [],
    id,
  };
}
