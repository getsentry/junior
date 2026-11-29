import { execFile } from "node:child_process";
import { mkdtemp, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { interceptTestHttp } from "@sentry/junior-testing/http";

const api = "https://api.github.com/repos/getsentry/deploy-bot";
const git = promisify(execFile);

function serve(request: Request) {
  return interceptTestHttp({
    provider: "github",
    request,
    upstreamUrl: new URL(request.url),
  });
}

it("serves the reviewed PR with passing checks and one diff for API and gh reads", async () => {
  const pr = await serve(new Request(`${api}/pulls/12`)).then((r) => r.json());
  // Feedback tools work only on a PR by the eval bot, id 12345.
  expect(pr).toMatchObject({
    number: 12,
    state: "open",
    user: { id: 12_345, login: "junior-eval[bot]" },
    head: { ref: "feat/gate-retries" },
  });
  const checks = await serve(
    new Request(`${api}/commits/${pr.head.sha}/check-runs`),
  ).then((r) => r.json());
  expect(checks.check_runs).toMatchObject([{ conclusion: "success" }]);

  // gh pr diff reads the PR number through GraphQL, then the diff.
  const graphql = await serve(
    new Request("https://api.github.com/graphql", {
      method: "POST",
      body: JSON.stringify({
        query:
          "query PullRequestByNumber($owner: String!, $repo: String!, $pr_number: Int!) { repository(owner: $owner, name: $repo) { pullRequest(number: $pr_number) {number,id} } }",
        variables: { owner: "getsentry", pr_number: 12, repo: "deploy-bot" },
      }),
    }),
  ).then((r) => r.json());
  expect(graphql.data.repository.pullRequest).toMatchObject({
    number: 12,
    headRefOid: pr.head.sha,
    mergeStateStatus: "CLEAN",
  });
  // The plugin's card parser drops a card without these fields.
  const cards = await serve(
    new Request("https://api.github.com/graphql", {
      method: "POST",
      body: JSON.stringify({
        operationName: "PullRequestCards",
        query: "query PullRequestCards { x }",
        variables: { owner0: "getsentry", name0: "deploy-bot", number0: 12 },
      }),
    }),
  ).then((r) => r.json());
  expect(cards.data.p0.pullRequest).toMatchObject({
    assignees: { nodes: [] },
    number: 12,
    updatedAt: expect.any(String),
  });
  const diff = await serve(
    new Request(`${api}/pulls/12`, {
      headers: { accept: "application/vnd.github.v3.diff" },
    }),
  ).then((r) => r.text());
  expect(diff).toContain("+DEFAULT_MAX_RETRIES = 3");
  expect(diff).toContain('os.environ.get("GATE_MAX_RETRIES"');
  expect(diff).toContain("+++ b/design/lead.md");
  const files = await serve(new Request(`${api}/pulls/12/files`)).then((r) =>
    r.json(),
  );
  expect(files.map((file: { filename: string }) => file.filename)).toEqual([
    "design/lead.md",
    "scripts/deploy_gate.py",
  ]);
  const page = await serve(
    new Request("https://github.com/getsentry/deploy-bot/pull/12"),
  ).then((r) => r.text());
  expect(page).toContain(pr.head.sha);
  expect(page).toContain(diff);

  // The feedback tool and webhook read a review by id.
  const review = await serve(new Request(`${api}/pulls/12/reviews/9003`)).then(
    (r) => r.json(),
  );
  expect(review).toMatchObject({
    id: 9_003,
    user: { login: "octo-requester" },
  });
  expect((await serve(new Request(`${api}/pulls/comments/9004`))).status).toBe(
    404,
  );
});

it("clones the reviewed PR's repository shallowly over git smart HTTP", async () => {
  // Forward a local git client to the fixture, as Sandbox egress does.
  const server = createServer(async (incoming, outgoing) => {
    const chunks: Buffer[] = [];
    for await (const chunk of incoming) chunks.push(chunk as Buffer);
    const headers = new Headers();
    for (const [key, value] of Object.entries(incoming.headers)) {
      if (typeof value === "string") headers.set(key, value);
    }
    const init: RequestInit = { method: incoming.method, headers };
    if (incoming.method === "POST") init.body = Buffer.concat(chunks);
    const response = await serve(
      new Request(`https://github.com${incoming.url}`, init),
    );
    outgoing.writeHead(response.status, Object.fromEntries(response.headers));
    outgoing.end(Buffer.from(await response.arrayBuffer()));
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const { port } = server.address() as { port: number };
  try {
    const target = join(await mkdtemp(join(tmpdir(), "clone-")), "deploy-bot");
    const remote = `http://127.0.0.1:${port}/getsentry/deploy-bot.git`;
    await git("git", ["clone", "--quiet", "--depth=1", remote, target]);
    await git("git", [
      "-C",
      target,
      "fetch",
      "--quiet",
      "--depth=1",
      "origin",
      "feat/gate-retries",
    ]);
    const { stdout } = await git("git", [
      "-C",
      target,
      "show",
      "FETCH_HEAD:scripts/deploy_gate.py",
    ]);
    expect(stdout).toContain("GATE_MAX_RETRIES");
    expect(
      await readFile(join(target, "scripts/deploy_gate.py"), "utf8"),
    ).not.toContain("GATE_MAX_RETRIES");
  } finally {
    server.close();
  }
});
