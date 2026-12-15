import * as z from "zod";
import { githubRequest } from "../credential-support.js";

export const PASSING_SUITE_CONCLUSIONS = new Set([
  "neutral",
  "skipped",
  "success",
]);

export type FinishedCheckSuites = { count: number; passing: number };

const checkSuiteSchema = z.object({
  app: z
    .object({
      name: z.string().nullable().optional(),
      slug: z.string().nullable().optional(),
    })
    .nullable()
    .optional(),
  conclusion: z.string().nullable().optional(),
  id: z.number(),
  latest_check_runs_count: z.number().nullable().optional(),
  status: z.string().nullable().optional(),
  updated_at: z.string().nullable().optional(),
});

export type CommitCheckSuite = z.infer<typeof checkSuiteSchema>;

const checkSuitesListResponseSchema = z.object({
  check_suites: z.array(checkSuiteSchema),
  total_count: z.number(),
});

const MAX_CHECK_SUITE_PAGES = 10;

export async function loadFinishedCheckSuites(args: {
  checkSuiteConclusion: string;
  checkSuiteId: number;
  headSha: string;
  owner: string;
  repoName: string;
  token: string;
}): Promise<
  | { finished: FinishedCheckSuites; latest: CommitCheckSuite | undefined }
  | undefined
> {
  const suites: CommitCheckSuite[] = [];
  let totalCount = 0;
  for (let page = 1; page <= MAX_CHECK_SUITE_PAGES; page += 1) {
    const response = checkSuitesListResponseSchema.parse(
      // oxlint-disable-next-line no-await-in-loop -- Stop paging once every check suite is read.
      await githubRequest(
        "https://api.github.com",
        `/repos/${encodeURIComponent(args.owner)}/${encodeURIComponent(args.repoName)}/commits/${args.headSha}/check-suites?per_page=100&page=${page}`,
        { token: args.token },
      ),
    );
    suites.push(...response.check_suites);
    totalCount = response.total_count;
    if (suites.length >= totalCount || response.check_suites.length === 0) {
      break;
    }
  }
  if (suites.length < totalCount) return undefined;
  const conclusions: string[] = [];
  let latest: CommitCheckSuite | undefined;
  for (const suite of suites) {
    const updatedAt = suite.updated_at ?? "";
    const latestAt = latest?.updated_at ?? "";
    if (
      suite.status === "completed" &&
      suite.conclusion &&
      (!latest ||
        updatedAt > latestAt ||
        (updatedAt === latestAt && suite.id === args.checkSuiteId))
    ) {
      latest = suite;
    }
    if (suite.id === args.checkSuiteId) {
      conclusions.push(args.checkSuiteConclusion);
    } else if (suite.status === "completed") {
      conclusions.push(suite.conclusion ?? "");
    } else if (
      suite.status !== "queued" ||
      suite.latest_check_runs_count !== 0 ||
      suite.app?.slug === "github-actions"
    ) {
      return undefined;
    }
  }
  if (!suites.some((suite) => suite.id === args.checkSuiteId)) {
    conclusions.push(args.checkSuiteConclusion);
  }
  return {
    finished: {
      count: conclusions.length,
      passing: conclusions.filter((conclusion) =>
        PASSING_SUITE_CONCLUSIONS.has(conclusion),
      ).length,
    },
    latest,
  };
}
