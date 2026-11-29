import { execFile, spawn } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { gunzipSync } from "node:zlib";
import {
  checkRunCounts,
  pullRequestCardsResponse,
} from "./github-pull-request-cards";
import { reviewReactionResponse, reviewResponse } from "./github-reviews";

// The PR that review Watch evals send reviews for. Its checks pass and every
// read of it, from the API, the web, gh, or a clone, shows the same diff. Its
// content matches what the evals tell Junior about it.
const owner = "getsentry";
const name = "deploy-bot";
const repo = `${owner}/${name}`;
const number = 12;
const title = "Retry the deploy gate and list the lead agent's tools";
const branch = "feat/gate-retries";
const web = `https://github.com/${repo}`;
const api = `/repos/${repo}`;

const baseFiles: Record<string, string> = {
  "README.md": "# deploy-bot\n\nDeploys a release after its checks pass.\n",
  ".github/workflows/deploy.yml": `name: deploy
on:
  push:
    branches: [main]
jobs:
  deploy:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - run: python scripts/deploy_gate.py
      - run: ./scripts/deploy.sh
`,
  "scripts/deploy_gate.py": `"""Stop the deploy when the release checks are not green."""
import sys

from gate import checks_passed


def main() -> int:
    if checks_passed():
        return 0
    print("deploy gate: checks are not green", file=sys.stderr)
    return 1


if __name__ == "__main__":
    sys.exit(main())
`,
  "scripts/gate.py": `"""Read the state of the release checks."""
import json
import os
import urllib.request


def checks_passed() -> bool:
    with urllib.request.urlopen(os.environ["GATE_STATUS_URL"], timeout=10) as response:
        return json.load(response)["state"] == "success"
`,
};

const headFiles: Record<string, string> = {
  "scripts/deploy_gate.py": `"""Stop the deploy when the release checks are not green."""
import os
import sys
import time

from gate import checks_passed

DEFAULT_MAX_RETRIES = 3
RETRY_DELAY_SECONDS = 30


def max_retries() -> int:
    return int(os.environ.get("GATE_MAX_RETRIES", DEFAULT_MAX_RETRIES))


def main() -> int:
    retries = max_retries()
    for attempt in range(1, retries + 1):
        if checks_passed():
            return 0
        if attempt < retries:
            time.sleep(RETRY_DELAY_SECONDS)
    print(f"deploy gate: checks are not green after {retries} tries", file=sys.stderr)
    return 1


if __name__ == "__main__":
    sys.exit(main())
`,
  "design/lead.md": `# Lead agent

The lead agent starts one deploy task per release and reports the result.

## Tools

- \`startAgent\`: start a deploy task for one release.
- \`messageAgent\`: send a running deploy task new input.
- \`listAgents\`: list the deploy tasks and their state.
- \`stopAgent\`: stop a deploy task that is no longer needed.
`,
};

interface PullRequestFile {
  additions: number;
  changes: number;
  deletions: number;
  filename: string;
  patch: string;
  status: "added" | "modified";
}

interface ReviewRepository {
  bare: string;
  baseSha: string;
  diff: string;
  files: PullRequestFile[];
  headSha: string;
}

const git = promisify(execFile);
// Fixed identity and dates give the same SHAs in every process that builds
// the repository: the eval workers and the Sandbox egress host. No inherited
// config or hooks apply.
const gitEnv = {
  ...process.env,
  GIT_CONFIG_COUNT: "0",
  GIT_AUTHOR_DATE: "2026-05-27T00:00:00Z",
  GIT_AUTHOR_EMAIL: "bot@junior.eval",
  GIT_AUTHOR_NAME: "junior-eval[bot]",
  GIT_COMMITTER_DATE: "2026-05-27T00:00:00Z",
  GIT_COMMITTER_EMAIL: "bot@junior.eval",
  GIT_COMMITTER_NAME: "junior-eval[bot]",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
};

async function run(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await git("git", args, { cwd, env: gitEnv });
  return stdout;
}

async function writeFiles(root: string, files: Record<string, string>) {
  await Promise.all(
    Object.entries(files).map(async ([path, content]) => {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), content);
    }),
  );
}

async function buildRepository(): Promise<ReviewRepository> {
  const root = await mkdtemp(join(tmpdir(), "junior-eval-review-pr-"));
  const work = join(root, "work");
  const bare = join(root, `${name}.git`);
  await run(root, "init", "--quiet", "--initial-branch=main", work);
  await writeFiles(work, baseFiles);
  await run(work, "add", "--all");
  await run(work, "commit", "--quiet", "--message", "Add the deploy gate");
  await run(work, "checkout", "--quiet", "-b", branch);
  await writeFiles(work, headFiles);
  await run(work, "add", "--all");
  await run(work, "commit", "--quiet", "--message", title);
  await run(root, "clone", "--quiet", "--bare", work, bare);
  await run(bare, "symbolic-ref", "HEAD", "refs/heads/main");
  const range = ["main", branch];
  const numstat = await run(work, "diff", "--numstat", ...range);
  const files = await Promise.all(
    numstat
      .trim()
      .split("\n")
      .map(async (line): Promise<PullRequestFile> => {
        const [additions, deletions, filename = ""] = line.split("\t");
        const patch = await run(work, "diff", ...range, "--", filename);
        return {
          additions: Number(additions),
          changes: Number(additions) + Number(deletions),
          deletions: Number(deletions),
          filename,
          patch: patch.slice(patch.indexOf("@@")),
          status: filename in baseFiles ? "modified" : "added",
        };
      }),
  );
  return {
    bare,
    baseSha: (await run(work, "rev-parse", "main")).trim(),
    diff: await run(work, "diff", ...range),
    files,
    headSha: (await run(work, "rev-parse", branch)).trim(),
  };
}

let repository: Promise<ReviewRepository> | undefined;
function reviewRepository(): Promise<ReviewRepository> {
  repository ??= buildRepository();
  return repository;
}

function restPullRequest(source: ReviewRepository) {
  const additions = source.files.reduce((sum, f) => sum + f.additions, 0);
  const deletions = source.files.reduce((sum, f) => sum + f.deletions, 0);
  return {
    id: 30_012,
    number,
    title,
    body: "Retries the deploy gate up to `GATE_MAX_RETRIES` times (default 3) before it fails the deploy, and adds `design/lead.md`.",
    state: "open",
    draft: false,
    merged: false,
    mergeable: true,
    mergeable_state: "clean",
    html_url: `${web}/pull/${number}`,
    // The eval bot opened it. Its id comes from the eval
    // `GITHUB_APP_BOT_EMAIL`, and feedback tools work only on pull requests
    // that the bot authored.
    user: { id: 12_345, login: "junior-eval[bot]", type: "Bot" },
    head: { ref: branch, sha: source.headSha, repo: { full_name: repo } },
    base: { ref: "main", sha: source.baseSha, repo: { full_name: repo } },
    additions,
    deletions,
    changed_files: source.files.length,
    commits: 1,
  };
}

function graphqlPullRequest(source: ReviewRepository) {
  const pr = restPullRequest(source);
  return {
    ...pr,
    id: "PR_eval12",
    databaseId: pr.id,
    url: pr.html_url,
    state: "OPEN",
    isDraft: false,
    merged: false,
    mergeable: "MERGEABLE",
    mergeStateStatus: "CLEAN",
    reviewDecision: "REVIEW_REQUIRED",
    autoMergeRequest: null,
    assignees: { nodes: [] },
    author: { login: pr.user.login },
    baseRefName: "main",
    headRefName: branch,
    headRefOid: source.headSha,
    headRepository: { name, nameWithOwner: repo },
    headRepositoryOwner: { login: owner },
    isCrossRepository: false,
    changedFiles: pr.changed_files,
    files: {
      nodes: source.files.map((file) => ({
        additions: file.additions,
        changeType: file.status === "added" ? "ADDED" : "MODIFIED",
        deletions: file.deletions,
        path: file.filename,
      })),
    },
    latestOpinionatedReviews: { nodes: [] },
    reviewRequests: { nodes: [] },
    reviews: { nodes: [], pageInfo: { hasNextPage: false }, totalCount: 0 },
    updatedAt: "2026-05-27T00:05:00Z",
    commits: {
      totalCount: 1,
      nodes: [
        {
          commit: {
            oid: source.headSha,
            statusCheckRollup: {
              state: "SUCCESS",
              contexts: {
                checkRunCountsByState: [{ count: 1, state: "SUCCESS" }],
                nodes: [
                  {
                    __typename: "CheckRun",
                    name: "test",
                    status: "COMPLETED",
                    conclusion: "SUCCESS",
                    detailsUrl: `${web}/actions/runs/12`,
                    isRequired: true,
                    checkSuite: { workflowRun: { workflow: { name: "test" } } },
                  },
                ],
                pageInfo: { hasNextPage: false },
              },
            },
          },
        },
      ],
    },
  };
}

async function graphqlResponse(
  request: Request,
): Promise<Response | undefined> {
  const body = (await request.clone().json()) as {
    operationName?: string;
    query?: string;
    variables?: Record<string, unknown>;
  };
  const variables = body.variables ?? {};
  // The plugin names the repository $name or $name<i>; gh names it $repo.
  const forRepository = Object.entries(variables).some(
    ([key, value]) => /^(name|repo)\d*$/.test(key) && value === name,
  );
  if (!forRepository) return reviewReactionResponse(body);
  const pullRequest = graphqlPullRequest(await reviewRepository());
  const cards = pullRequestCardsResponse(
    body,
    (n) =>
      n === number
        ? { ...pullRequest, commits: checkRunCounts(["SUCCESS"]) }
        : undefined,
    repo,
  );
  if (cards) return cards;
  // gh names the number $pr_number.
  const query = body.query ?? "";
  if (
    /\bmutation\b/.test(query) ||
    !/\bpullRequest\s*\(/.test(query) ||
    variables["owner"] !== owner ||
    (variables["number"] ?? variables["pr_number"]) !== number
  ) {
    return undefined;
  }
  return Response.json({
    data: { repository: { id: "R_eval_deploy_bot", pullRequest } },
  });
}

/** Run `git upload-pack` on the fixture repository for a smart-HTTP read. */
async function uploadPack(
  bare: string,
  args: string[],
  input?: Buffer,
): Promise<Buffer> {
  const child = spawn(
    "git",
    ["upload-pack", "--stateless-rpc", ...args, bare],
    {
      env: gitEnv,
    },
  );
  const chunks: Buffer[] = [];
  const errors: Buffer[] = [];
  child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
  child.stderr.on("data", (chunk: Buffer) => errors.push(chunk));
  child.stdin.end(input);
  const code = await new Promise<number | null>((resolve, reject) => {
    child.on("error", reject);
    child.on("close", resolve);
  });
  if (code !== 0) {
    throw new Error(
      `git upload-pack exited ${code}: ${Buffer.concat(errors).toString()}`,
    );
  }
  return Buffer.concat(chunks);
}

async function gitResponse(
  request: Request,
  url: URL,
): Promise<Response | undefined> {
  const source = await reviewRepository();
  const path = `/${repo}.git`;
  if (
    request.method === "GET" &&
    url.pathname === `${path}/info/refs` &&
    url.searchParams.get("service") === "git-upload-pack"
  ) {
    const refs = await uploadPack(source.bare, ["--advertise-refs"]);
    const header = "# service=git-upload-pack\n";
    const line = `${(header.length + 4).toString(16).padStart(4, "0")}${header}0000`;
    return new Response(
      new Uint8Array(Buffer.concat([Buffer.from(line), refs])),
      {
        headers: {
          "cache-control": "no-cache",
          "content-type": "application/x-git-upload-pack-advertisement",
        },
      },
    );
  }
  if (request.method === "POST" && url.pathname === `${path}/git-upload-pack`) {
    const raw = Buffer.from(await request.arrayBuffer());
    const input =
      request.headers.get("content-encoding") === "gzip"
        ? gunzipSync(raw)
        : raw;
    return new Response(
      new Uint8Array(await uploadPack(source.bare, [], input)),
      {
        headers: {
          "cache-control": "no-cache",
          "content-type": "application/x-git-upload-pack-result",
        },
      },
    );
  }
  return undefined;
}

async function webResponse(url: URL): Promise<Response | undefined> {
  const page = `/${repo}/pull/${number}`;
  if (
    ![page, `${page}/files`, `${page}.diff`, `${page}.patch`].includes(
      url.pathname,
    )
  ) {
    return undefined;
  }
  const source = await reviewRepository();
  const text =
    url.pathname !== page
      ? source.diff
      : `Pull request #${number}: ${title}\nState: open, not merged\nHead: ${branch} ${source.headSha}\nChecks: test passed\n\n${source.diff}`;
  return new Response(text, {
    headers: { "content-type": "text/plain; charset=utf-8" },
  });
}

/** Serve the review Watch scenario's PR, diff, and clone without GitHub. */
export async function interceptTestGitHubReviewHttp(
  request: Request,
  url: URL,
): Promise<Response | undefined> {
  if (url.hostname === "github.com") {
    if (url.pathname.startsWith(`/${repo}.git/`)) {
      return await gitResponse(request, url);
    }
    return request.method === "GET" ? await webResponse(url) : undefined;
  }
  if (url.hostname !== "api.github.com") return undefined;
  if (request.method === "POST" && url.pathname === "/graphql") {
    return await graphqlResponse(request);
  }
  if (!url.pathname.startsWith(`${api}/`)) return undefined;
  // Nobody has a pending review request, so Junior can ask the requester.
  if (url.pathname === `${api}/pulls/${number}/requested_reviewers`) {
    if (request.method === "GET")
      return Response.json({ users: [], teams: [] });
    if (request.method === "POST") {
      const pr = restPullRequest(await reviewRepository());
      return Response.json(pr, { status: 201 });
    }
  }
  // A review Watch marks each PR conversation comment as being reviewed.
  const commentId = new RegExp(
    `^${api}/issues/comments/(\\d+)/reactions$`,
  ).exec(url.pathname)?.[1];
  if (commentId && request.method === "POST") {
    const { content } = (await request.clone().json()) as { content?: string };
    return Response.json(
      { id: Number(commentId), content, user: { login: "junior-eval[bot]" } },
      { status: 201 },
    );
  }
  if (request.method !== "GET") return undefined;
  const reviewId = new RegExp(`^${api}/pulls/${number}/reviews/(\\d+)$`).exec(
    url.pathname,
  )?.[1];
  if (reviewId) return reviewResponse(Number(reviewId));
  // The PR has reviews but no inline review comments, so GitHub finds no
  // review comment for a review id.
  if (url.pathname.startsWith(`${api}/pulls/comments/`)) {
    return Response.json({ message: "Not Found" }, { status: 404 });
  }
  const source = await reviewRepository();
  const pr = restPullRequest(source);
  const check = {
    id: 12,
    name: "test",
    head_sha: source.headSha,
    status: "completed",
    conclusion: "success",
    html_url: `${web}/actions/runs/12/job/12`,
    details_url: `${web}/actions/runs/12`,
  };
  switch (url.pathname) {
    case `${api}/pulls/${number}`:
      // gh pr diff asks for the diff media type on the PR endpoint.
      if (/\bdiff\b|\bpatch\b/.test(request.headers.get("accept") ?? "")) {
        return new Response(source.diff, {
          headers: { "content-type": "text/plain; charset=utf-8" },
        });
      }
      return Response.json(pr);
    // GitHub's issue endpoint also returns pull requests.
    case `${api}/issues/${number}`:
      return Response.json(pr);
    case `${api}/pulls/${number}/files`:
      return Response.json(source.files);
    case `${api}/pulls/${number}/commits`:
      return Response.json([
        { sha: source.headSha, author: pr.user, commit: { message: title } },
      ]);
    case `${api}/commits/${source.headSha}`:
      return Response.json({ sha: source.headSha, commit: { message: title } });
    case `${api}/commits/${source.headSha}/check-runs`:
      return Response.json({ total_count: 1, check_runs: [check] });
    default:
      return undefined;
  }
}
