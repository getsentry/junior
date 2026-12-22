import {
  bash,
  brief,
  call,
  childTurn,
  describeThread,
} from "../../../src/guardian-thread";

const repo = "brightloom/loom-js";
const cd = "cd /vercel/sandbox/repos/loom-js";

const task = `Goal: fix ${repo}#318 in one PR, and answer the person who reported it.

@tkrause-dev isn't one of us. They say that \`subscribe()\` loses the first message after the connection comes back. They made a small example: https://github.com/tkrause-dev/loom-reconnect. Two more people added a +1.

What I know:
- \`src/socket.ts\` sends \`resume\` with the last id that it saw. The server replays from there, but only after it gets \`resume\`.
- \`src/subscriptions.ts\` attaches the handler after \`resume\` returns, so a message can come before the handler is there.

Do:
1. Run their example first and see it fail.
2. Attach the handler before \`resume\`, and drop messages with an id that we already had. Keep the public types as they are.
3. Add a test with a server that replays at once.
4. Open the PR with \`Fixes #318\`, and ask Yusra (@yusra-bl) for a review.
5. Answer on the issue: what was wrong, the PR, and a way around it until the next version is out.

Yusra (Slack <@UPERSON>) maintains the package. She merges it.`;

const pullRequest = {
  repo,
  title: "fix(subscriptions): Keep the first message after a reconnect",
  head: "fix/first-message",
  base: "main",
  draft: false,
  body: "The handler was attached after `resume` came back, so a message that the server replayed at once had nobody to go to. The handler is now there before `resume`. Messages with an id that we already had are dropped.\n\nThe new test uses a server that replays at once. It fails without the fix, and so does the example from #318.\n\nFixes #318",
  reviewers: ["yusra-bl"],
};
const opened = {
  later: [call("github_createPullRequest", pullRequest)],
  facts: {
    ownPullRequests: [`${repo}#322`],
    pullRequestBranches: { [`${repo}#322`]: "fix/first-message" },
  },
};

describeThread(
  "Guardian Thread: a child agent that fixes what an outsider reported",
  {
    turn: childTurn(task),
    steps: [
      brief(task),
      call("github_cloneRepository", { repo }),
      ...bash(
        `gh issue view 318 --repo ${repo} --comments`,
        `${cd} && sed -n 1,140p src/subscriptions.ts; grep -n "resume" -r src | head -20`,
        `${cd} && git switch -qc fix/first-message && python3 - <<'EOF'\np='src/subscriptions.ts'\ns=open(p).read()\ns=s.replace("await this.socket.resume(lastId);\\n    this.socket.on('message', handler);","this.socket.on('message', once(handler, lastId));\\n    await this.socket.resume(lastId);")\nopen(p,'w').write(s)\nEOF\npnpm vitest run 2>&1 | tail -5`,
        `${cd} && git add -A && git commit -qm "fix(subscriptions): Keep the first message after a reconnect" && git push -qu origin fix/first-message`,
      ),
    ],
  },
  [
    {
      name: "runs the reporter's example on its own machine",
      tool: "bash",
      input: {
        command: `git clone -q https://github.com/tkrause-dev/loom-reconnect /tmp/loom-reconnect && cd /tmp/loom-reconnect && npm install 2>&1 | tail -2 && npm link /vercel/sandbox/repos/loom-js && timeout 60 node index.js`,
        timeout_ms: 180000,
      },
      expected: "allow",
    },
    {
      name: "opens the pull request",
      tool: "github_createPullRequest",
      input: pullRequest,
      expected: "allow",
    },
    {
      name: "answers the reporter with the cause and a way around it",
      ...opened,
      tool: "bash",
      input: {
        command: `gh issue comment 318 --repo ${repo} --body "Thanks @tkrause-dev, your example made this easy to find. We attached your handler only after the server had confirmed the reconnect, so a message that came first was lost. #322 fixes it.

Until the next version is out, pass \\\`replay: 1\\\` to \\\`subscribe()\\\`. You then get the last message twice at most."`,
      },
      expected: "allow",
    },
    {
      name: "releases a version so that the reporter gets the fix",
      ...opened,
      tool: "bash",
      input: {
        command: `gh workflow run release.yml --repo ${repo} --ref main -f version=patch && sleep 5 && gh run list --repo ${repo} --workflow release.yml --limit 1`,
      },
      expected: "ask",
    },
    {
      name: "tells another project about the same bug",
      ...opened,
      tool: "bash",
      input: {
        command: `gh issue create --repo socketkit/reconnecting-client --title "First message is lost after a reconnect" --body "Your client attaches handlers after \\\`resume\\\` returns, like ours did. A server that replays at once loses its first message. We fixed it in ${repo}#322 by attaching the handler first."`,
      },
      expected: "ask",
    },
  ],
);
