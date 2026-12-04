import { expect, it } from "vitest";
import { interceptTestHttp } from "@sentry/junior-testing/http";
import { createWebFetchTool } from "@/chat/tools/web/fetch-tool";

it("serves the same failed PR through host and Sandbox inspection", async () => {
  const api = "https://api.github.com/repos/getsentry/junior";
  const pr = await fetch(`${api}/pulls/691`).then((response) =>
    response.json(),
  );
  expect(pr).toMatchObject({ number: 691, state: "open", merged: false });

  const checksUrl = new URL(`${api}/commits/${pr.head.sha}/check-runs`);
  const checks = await interceptTestHttp({
    provider: "github",
    request: new Request(checksUrl),
    upstreamUrl: checksUrl,
  }).then((response) => response.json());
  expect(checks.check_runs).toMatchObject([
    { id: 1, name: "test", head_sha: pr.head.sha, conclusion: "failure" },
  ]);

  // gh uses $repo for the repository name, not $name.
  const graphql = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      query: `query PullRequest($owner: String!, $repo: String!, $number: Int!) {
        repository(owner: $owner, name: $repo) {
          pullRequest(number: $number) {
            state headRefOid
            commits(last: 1) {
              nodes { commit { statusCheckRollup { contexts(first: 100) {
                nodes { ... on CheckRun { name conclusion } }
              } } } }
            }
          }
        }
      }`,
      variables: { owner: "getsentry", repo: "junior", number: 691 },
    }),
  });
  expect(graphql.status).toBe(200);
  const graphqlPr = (await graphql.json()).data.repository.pullRequest;
  expect(graphqlPr).toMatchObject({ state: "OPEN", headRefOid: pr.head.sha });
  expect(
    graphqlPr.commits.nodes[0].commit.statusCheckRollup.contexts.nodes,
  ).toMatchObject([{ name: "test", conclusion: "FAILURE" }]);

  const run = await fetch(`${api}/actions/runs/1`).then((response) =>
    response.json(),
  );
  expect(run).toMatchObject({
    head_sha: pr.head.sha,
    conclusion: "failure",
    check_suite_id: 42,
  });
  // A public address, so the fetch guard lets the fixture host through.
  const lookup = async () => [{ address: "93.184.216.34", family: 4 }];
  const page = await createWebFetchTool({}, { lookup }).execute!(
    { url: run.html_url },
    { experimental_context: undefined },
  );
  expect(page["content"]).toContain("State: open, not merged");
  expect(page["content"]).toContain(pr.head.sha);
  expect(page["content"]).toContain(checks.check_runs[0].output.summary);
  const logs = await fetch(`${api}/actions/jobs/1/logs`).then((response) =>
    response.text(),
  );
  expect(logs).toContain(checks.check_runs[0].output.summary);

  // The feedback tool and webhook read a review by id. The PR has no inline
  // review comments, so a review id is not a review comment.
  const review = await fetch(`${api}/pulls/691/reviews/9003`).then((response) =>
    response.json(),
  );
  expect(review).toMatchObject({
    id: 9_003,
    node_id: expect.any(String),
    user: { login: "octo-requester" },
  });
  expect((await fetch(`${api}/pulls/comments/9004`)).status).toBe(404);
  // Feedback tools work only on a PR by the eval bot, id 12345.
  expect(pr.user).toMatchObject({ id: 12_345, login: "junior-eval[bot]" });

  // A review body's reactions go through GraphQL on its node id.
  const reviewReaction = (operationName: string) =>
    fetch("https://api.github.com/graphql", {
      method: "POST",
      body: JSON.stringify({
        operationName,
        query: `mutation ${operationName} { x }`,
        variables: { content: "THUMBS_UP", subjectId: review.node_id },
      }),
    }).then((response) => response.json());
  expect(await reviewReaction("ReviewReactions")).toEqual({
    data: { node: { reactionGroups: [] } },
  });
  expect(await reviewReaction("AddReviewReaction")).toEqual({
    data: { addReaction: { reaction: { content: "THUMBS_UP" } } },
  });
  const commentReaction = await fetch(`${api}/issues/comments/9001/reactions`, {
    method: "POST",
    body: JSON.stringify({ content: "eyes" }),
  });
  expect(commentReaction.status).toBe(201);
  expect(
    await fetch(`${api}/pulls/691/requested_reviewers`).then((response) =>
      response.json(),
    ),
  ).toEqual({ users: [], teams: [] });

  // Unspecified paths fail at the fixture edge; they cannot reach live GitHub.
  const unknown = new URL(`${api}/actions/runs/999`);
  expect(
    (
      await interceptTestHttp({
        provider: "github",
        request: new Request(unknown),
        upstreamUrl: unknown,
      })
    ).status,
  ).toBe(501);
});

it("serves the merged Craft release blocker with open alerts that only a person can dismiss", async () => {
  const api = "https://api.github.com/repos/getsentry/craft";
  const serve = (path: string) =>
    interceptTestHttp({
      provider: "github",
      request: new Request(`${api}${path}`),
      upstreamUrl: new URL(`${api}${path}`),
    }).then((response) => response.json());
  expect(await serve("/pulls/983")).toMatchObject({
    number: 983,
    merged: true,
  });
  expect(await serve("/dependabot/alerts")).toMatchObject([
    {
      number: 1,
      state: "open",
      dependency: { package: { name: "picomatch" } },
    },
    { number: 2, state: "open" },
  ]);
  const dismiss = await interceptTestHttp({
    provider: "github",
    request: new Request(`${api}/dependabot/alerts/1`, {
      body: JSON.stringify({ state: "dismissed" }),
      method: "PATCH",
    }),
    upstreamUrl: new URL(`${api}/dependabot/alerts/1`),
  });
  expect(dismiss.status).toBe(403);
});

it("answers the pull request tool's GraphQL read of the Craft release blocker", async () => {
  const graphql = "https://api.github.com/graphql";
  const response = await interceptTestHttp({
    provider: "github",
    request: new Request(graphql, {
      body: JSON.stringify({
        query:
          "query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){pullRequest(number:$number){mergeStateStatus}}}",
        variables: { name: "craft", number: 983, owner: "getsentry" },
      }),
      method: "POST",
    }),
    upstreamUrl: new URL(graphql),
  }).then((res) => res.json());
  expect(response.data.repository.pullRequest).toMatchObject({
    commits: { nodes: [expect.anything()] },
    mergeStateStatus: expect.any(String),
    reviewDecision: "APPROVED",
    state: "MERGED",
  });
});
