import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  findIosSnapshotBase,
  findIosSnapshotBaseline,
  syncIosSnapshotComment,
} from "./ios-snapshot-comment.mjs";

const context = {
  repo: { owner: "getsentry", repo: "junior" },
  runId: 7,
  sha: "merge-sha",
  payload: { pull_request: { number: 12, head: { sha: "head-sha" } } },
};
const changed = {
  file: "JuniorThreads_ThreadComposer.swift_Empty_light.png",
  images: {
    baseline: "images/baseline/empty.png",
    candidate: "images/candidate/empty.png",
    diff: "images/diff/empty.png",
  },
  status: "changed",
};
const added = {
  file: "JuniorThreads_MessageRow.swift_New.png",
  images: { candidate: "images/candidate/new #1.png" },
  status: "added",
};
const unchanged = {
  file: "JuniorThreads_MessageRow.swift_Same.png",
  images: { candidate: "images/candidate/same.png" },
  status: "unchanged",
};
const ownComment = {
  id: 3,
  user: { type: "Bot" },
  body: "<!-- ios-snapshots -->\nold",
};

function fakeGithub({ comments = [], runs = {} } = {}) {
  const calls = [];
  const record =
    (name, data = {}) =>
    async (params) => {
      calls.push([name, params]);
      return { data };
    };
  return {
    calls,
    named: (name) =>
      calls.filter(([call]) => call === name).map(([, params]) => params),
    paginate: async () => comments,
    rest: {
      actions: {
        listWorkflowRuns: async ({ head_sha }) => ({
          data: { workflow_runs: runs[head_sha] ?? [] },
        }),
      },
      repos: {
        listCommits: record("listCommits", [{ sha: "last-ios-sha" }]),
      },
      git: {
        getCommit: record("getCommit", { parents: [{ sha: "main-sha" }] }),
        createBlob: record("createBlob", { sha: "blob-sha" }),
        createTree: record("createTree", { sha: "tree-sha" }),
        createCommit: record("createCommit", { sha: "commit-sha" }),
        createRef: record("createRef"),
      },
      issues: {
        listComments: record("listComments"),
        createComment: record("createComment"),
        updateComment: record("updateComment"),
        deleteComment: record("deleteComment"),
      },
    },
  };
}

async function sync(t, files, comments) {
  const reportDir = await mkdtemp(path.join(os.tmpdir(), "ios-snapshots-"));
  t.after(() => rm(reportDir, { recursive: true }));
  const count = (status) =>
    files.filter((file) => file.status === status).length;
  await writeFile(
    path.join(reportDir, "report.json"),
    JSON.stringify({
      files,
      summary: {
        added: count("added"),
        changed: count("changed"),
        removed: count("removed"),
      },
    }),
  );
  for (const image of files.flatMap((file) => Object.values(file.images))) {
    await mkdir(path.join(reportDir, path.dirname(image)), { recursive: true });
    await writeFile(path.join(reportDir, image), "png");
  }
  const github = fakeGithub({ comments });
  await syncIosSnapshotComment({ github, context, reportDir });
  return github;
}

test("comments with the images of only the previews that differ", async (t) => {
  const github = await sync(t, [changed, added, unchanged], []);

  const [{ body, issue_number }] = github.named("createComment");
  const root = "https://raw.githubusercontent.com/getsentry/junior/commit-sha";
  assert.equal(issue_number, 12);
  assert.match(body, /1 changed · 1 added · 0 removed/);
  assert.ok(
    body.includes(
      `| ThreadComposer · Empty light | <img src="${root}/images/baseline/empty.png" width="240"> |`,
    ),
  );
  assert.ok(
    body.includes(
      `| MessageRow · New | — | <img src="${root}/images/candidate/new%20%231.png" width="240"> | — |`,
    ),
  );
  assert.doesNotMatch(body, /Same/);
  assert.equal(github.named("createBlob").length, 4);
});

test("saves the images where the Frameshift cleanup deletes them", async (t) => {
  const github = await sync(t, [changed], []);

  const [{ ref, sha }] = github.named("createRef");
  assert.match(ref, /^refs\/tags\/frameshift-report\/at-\d+\/head-sha\/ios-7$/);
  assert.equal(sha, "commit-sha");
});

test("updates its own comment, not the comment of another tool", async (t) => {
  const other = {
    id: 2,
    user: { type: "Bot" },
    body: "<!-- frameshift-report -->",
  };
  const github = await sync(t, [changed], [other, ownComment]);

  assert.deepEqual(
    github.named("updateComment").map((params) => params.comment_id),
    [3],
  );
  assert.deepEqual(github.named("createComment"), []);
});

test("posts nothing when every preview matches", async (t) => {
  const github = await sync(t, [unchanged], []);

  assert.deepEqual(github.calls, []);
});

test("deletes its comment when the difference is gone", async (t) => {
  const github = await sync(t, [unchanged], [ownComment]);

  assert.deepEqual(github.calls, [
    ["deleteComment", { ...context.repo, comment_id: 3 }],
  ]);
});

async function findBase(ref, runs) {
  const github = fakeGithub({ runs });
  const base = { ref, sha: "base-head-sha", repo: { default_branch: "main" } };
  let sha;
  await findIosSnapshotBase({
    github,
    context: { ...context, payload: { pull_request: { base } } },
    core: {
      setOutput: (_name, value) => {
        sha = value;
      },
    },
  });
  return { sha, from: github.named("listCommits")[0]?.sha };
}

test("compares with the last iOS commit of the main that it merged", async () => {
  assert.deepEqual(await findBase("main", {}), {
    sha: "last-ios-sha",
    from: "main-sha",
  });
});

test("compares a stacked pull request with the head below it", async () => {
  const running = { "base-head-sha": [{ id: 1, conclusion: null }] };
  assert.equal((await findBase("feature", running)).sha, "base-head-sha");

  const failed = { "base-head-sha": [{ id: 1, conclusion: "failure" }] };
  assert.deepEqual(await findBase("feature", failed), {
    sha: "last-ios-sha",
    from: "base-head-sha",
  });
});

test("gives the finished run that rendered the base commit, or none", async () => {
  const find = async (runs) => {
    const outputs = {};
    const notices = [];
    await findIosSnapshotBaseline({
      github: fakeGithub({ runs: { "base-sha": runs } }),
      context,
      core: {
        setOutput: (name, value) => {
          outputs[name] = value;
        },
        notice: (text) => notices.push(text),
      },
      sha: "base-sha",
    });
    return { outputs, notices: notices.length };
  };

  assert.deepEqual(await find([{ id: 98, conclusion: null }]), {
    outputs: {},
    notices: 1,
  });
  assert.deepEqual(await find([{ id: 99, conclusion: "success" }]), {
    outputs: { "run-id": "99" },
    notices: 0,
  });
});
