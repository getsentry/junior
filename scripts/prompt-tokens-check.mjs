import fs from "node:fs";
import {
  assertPromptTokenStats,
  promptTokensTitle,
  renderPromptTokensReport,
} from "./prompt-tokens.mjs";

const STATUS_CONTEXT = "prompt tokens";

export function promptTokensArtifactName(sha) {
  return `prompt-tokens-${sha}`;
}

function baseSha(context) {
  return context.payload.pull_request?.base.sha ?? context.payload.before;
}

export async function findPromptTokensBase({ github, context, core }) {
  const sha = baseSha(context);
  if (!sha) {
    core.info("The event has no base commit.");
    return;
  }
  const { data } = await github.rest.actions.listArtifactsForRepo({
    owner: context.repo.owner,
    repo: context.repo.repo,
    name: promptTokensArtifactName(sha),
  });
  const artifact = data.artifacts.find((item) => !item.expired);
  if (!artifact?.workflow_run?.id) {
    core.info(`No prompt token stats for ${sha}.`);
    return;
  }
  core.setOutput("run-id", String(artifact.workflow_run.id));
  core.setOutput("sha", sha);
}

function readStats(file) {
  return assertPromptTokenStats(JSON.parse(fs.readFileSync(file, "utf8")));
}

export async function publishPromptTokensStatus({
  github,
  context,
  core,
  statsPath,
  basePath,
  baseSha: baseCommit,
}) {
  const stats = readStats(statsPath);
  const base = basePath ? readStats(basePath) : undefined;
  const shortSha = baseCommit.slice(0, 7);
  const report = renderPromptTokensReport(stats, base, `\`${shortSha}\``);
  await core.summary.addRaw(report).write();
  await github.rest.repos.createCommitStatus({
    owner: context.repo.owner,
    repo: context.repo.repo,
    sha: context.payload.pull_request?.head.sha ?? context.sha,
    state: "success",
    context: STATUS_CONTEXT,
    description: promptTokensTitle(stats, base, shortSha),
    target_url: `${context.serverUrl}/${context.repo.owner}/${context.repo.repo}/actions/runs/${context.runId}`,
  });
}
