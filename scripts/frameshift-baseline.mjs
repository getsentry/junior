export function frameshiftBaselineArtifactName(sha) {
  return `frameshift-baseline-v1-${sha}`;
}

export async function findFrameshiftBaseline({ github, context, core }) {
  const { owner, repo } = context.repo;
  const { data: commit } = await github.rest.git.getCommit({
    owner,
    repo,
    commit_sha: context.sha,
  });
  const sha = commit.parents[0]?.sha;
  if (!sha) {
    throw new Error(`Commit ${context.sha} has no parent.`);
  }
  const { data } = await github.rest.actions.listArtifactsForRepo({
    owner,
    repo,
    name: frameshiftBaselineArtifactName(sha),
  });
  const found = data.artifacts.some((artifact) => !artifact.expired);
  core.setOutput("sha", sha);
  core.setOutput("found", String(found));
  if (!found) {
    core.info(
      `No baseline exists for ${sha}. The first default-branch run will create it.`,
    );
  }
}
