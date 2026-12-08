/**
 * Read whether every check suite on one commit finished, for
 * `pull_request.checks.completed` and `pull_request.checks.passed`.
 */
import * as z from "zod";
import { githubRequest } from "../credential-support.js";

/** Suite conclusions that count as passing for `pull_request.checks.passed`. */
export const PASSING_SUITE_CONCLUSIONS = new Set([
  "neutral",
  "skipped",
  "success",
]);

/** The suites that count on a commit whose suites all finished. */
export type FinishedCheckSuites = { count: number; passing: number };

/** The check suites of a commit: { total_count, check_suites }. */
const checkSuitesListResponseSchema = z.object({
  check_suites: z.array(
    z.object({
      app: z
        .object({ slug: z.string().nullable().optional() })
        .nullable()
        .optional(),
      conclusion: z.string().nullable().optional(),
      id: z.number(),
      latest_check_runs_count: z.number().nullable().optional(),
      status: z.string().nullable().optional(),
    }),
  ),
  total_count: z.number(),
});

/** Pages of 100 check suites to read for one commit before giving up. */
const MAX_CHECK_SUITE_PAGES = 10;

/**
 * When every check suite on one commit finished, the number of suites that
 * count and how many of them passed. The webhook's suite finished with
 * `checkSuiteConclusion`. A queued suite with no check runs does not count:
 * GitHub makes one for each app that can write checks. A GitHub Actions
 * suite always counts, because it can be queued before it adds runs.
 */
export async function loadFinishedCheckSuites(args: {
  checkSuiteConclusion: string;
  checkSuiteId: number;
  headSha: string;
  owner: string;
  repoName: string;
  token: string;
}): Promise<FinishedCheckSuites | undefined> {
  const suites: z.infer<typeof checkSuitesListResponseSchema>["check_suites"] =
    [];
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
  for (const suite of suites) {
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
    count: conclusions.length,
    passing: conclusions.filter((conclusion) =>
      PASSING_SUITE_CONCLUSIONS.has(conclusion),
    ).length,
  };
}
