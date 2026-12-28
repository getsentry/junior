import { readFile } from "node:fs/promises";
import path from "node:path";

const COMMENT_MARKER = "<!-- ios-snapshots -->";
const MAX_ROWS = 20;
const IMAGE_KINDS = ["baseline", "candidate", "diff"];

async function listSnapshotRuns({ github, context, sha }) {
  const { data } = await github.rest.actions.listWorkflowRuns({
    ...context.repo,
    workflow_id: "ios-snapshots.yml",
    head_sha: sha,
  });
  return data.workflow_runs;
}

export async function findIosSnapshotBase({ github, context, core }) {
  const { repo } = context;
  const { base } = context.payload.pull_request;
  let sha = base.sha;
  if (base.ref === base.repo.default_branch) {
    const { data: merge } = await github.rest.git.getCommit({
      ...repo,
      commit_sha: context.sha,
    });
    sha = merge.parents[0].sha;
  }
  const runs = await listSnapshotRuns({ github, context, sha });
  if (!runs.some((run) => [null, "success"].includes(run.conclusion))) {
    const { data: commits } = await github.rest.repos.listCommits({
      ...repo,
      path: "apps/ios",
      sha,
      per_page: 1,
    });
    sha = commits[0].sha;
  }
  core.setOutput("sha", sha);
}

export async function findIosSnapshotBaseline({ github, context, core, sha }) {
  const runs = await listSnapshotRuns({ github, context, sha });
  const run = runs.find(({ conclusion }) => conclusion === "success");
  if (!run) {
    core.notice(
      `${sha} has no iOS snapshots to compare with, so there is no image comment.`,
    );
    return;
  }
  core.setOutput("run-id", String(run.id));
}

function previewName(file) {
  return file
    .replace(/\.png$/, "")
    .replace(/^[^_]+_/, "")
    .replace(".swift_", " · ")
    .replaceAll("_", " ");
}

function renderRow(file, imageRoot) {
  const images = IMAGE_KINDS.map((kind) => {
    const image = file.images[kind];
    if (!image) return "—";
    const url = `${imageRoot}/${image.split("/").map(encodeURIComponent).join("/")}`;
    return `<img src="${url}" width="240">`;
  });
  return `| ${[previewName(file.file), ...images].join(" | ")} |`;
}

function renderComment({ report, files, imageRoot }) {
  const { changed, added, removed } = report.summary;
  const lines = [
    COMMENT_MARKER,
    `**iOS previews:** ${changed} changed · ${added} added · ${removed} removed`,
    "",
    "| Preview | Before | After | Difference |",
    "| :--- | :---: | :---: | :---: |",
    ...files.slice(0, MAX_ROWS).map((file) => renderRow(file, imageRoot)),
  ];
  if (files.length > MAX_ROWS) {
    lines.push("", `${files.length - MAX_ROWS} more in Sentry Snapshots.`);
  }
  return lines.join("\n");
}

async function publishImages({ github, context, reportDir, files, headSha }) {
  const { repo } = context;
  const images = files
    .slice(0, MAX_ROWS)
    .flatMap((file) => IMAGE_KINDS.map((kind) => file.images[kind]))
    .filter(Boolean);
  const tree = await Promise.all(
    images.map(async (image) => {
      const { data } = await github.rest.git.createBlob({
        ...repo,
        content: await readFile(path.join(reportDir, image), "base64"),
        encoding: "base64",
      });
      return { path: image, mode: "100644", type: "blob", sha: data.sha };
    }),
  );
  const { data: root } = await github.rest.git.createTree({ ...repo, tree });
  const { data: commit } = await github.rest.git.createCommit({
    ...repo,
    message: `iOS snapshots for ${headSha}`,
    tree: root.sha,
    parents: [],
  });
  const publishedAt = Math.floor(Date.now() / 1000);
  await github.rest.git.createRef({
    ...repo,
    ref: `refs/tags/frameshift-report/at-${publishedAt}/${headSha}/ios-${context.runId}`,
    sha: commit.sha,
  });
  return `https://raw.githubusercontent.com/${repo.owner}/${repo.repo}/${commit.sha}`;
}

export async function syncIosSnapshotComment({ github, context, reportDir }) {
  const { repo } = context;
  const { number, head } = context.payload.pull_request;
  const report = JSON.parse(
    await readFile(path.join(reportDir, "report.json"), "utf8"),
  );
  const files = report.files.filter((file) => file.status !== "unchanged");
  const comments = await github.paginate(github.rest.issues.listComments, {
    ...repo,
    issue_number: number,
    per_page: 100,
  });
  const existing = comments.find(
    (comment) =>
      comment.user.type === "Bot" && comment.body.startsWith(COMMENT_MARKER),
  );

  if (files.length === 0) {
    if (existing) {
      await github.rest.issues.deleteComment({
        ...repo,
        comment_id: existing.id,
      });
    }
    return;
  }

  const imageRoot = await publishImages({
    github,
    context,
    reportDir,
    files,
    headSha: head.sha,
  });
  const body = renderComment({ report, files, imageRoot });
  if (existing) {
    await github.rest.issues.updateComment({
      ...repo,
      comment_id: existing.id,
      body,
    });
  } else {
    await github.rest.issues.createComment({
      ...repo,
      issue_number: number,
      body,
    });
  }
}
