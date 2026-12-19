export function gitHubResourceUrl(input: {
  identifier: string;
  resourceType: string;
}): string | undefined {
  if (input.resourceType === "repository") {
    return `https://github.com/${input.identifier}`;
  }
  if (input.resourceType === "workflow_run") {
    const [, repo, runId] = input.identifier.split(":");
    return repo && runId
      ? `https://github.com/${repo}/actions/runs/${runId}`
      : undefined;
  }
  const [repo, number] = input.identifier.split("#");
  if (!repo || !number) return undefined;
  if (input.resourceType === "pull_request") {
    return `https://github.com/${repo}/pull/${number}`;
  }
  if (input.resourceType === "issue") {
    return `https://github.com/${repo}/issues/${number}`;
  }
  return undefined;
}

const RESOURCE_PAGES = new Map([
  ["issues", "issue"],
  ["pull", "pull_request"],
]);

export function gitHubUrlResource(
  url: string,
): { identifier: string; resourceType: string } | undefined {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== "https:" || parsed.hostname !== "github.com") {
    return undefined;
  }
  const [owner, repo, page, number, runId] = parsed.pathname
    .split("/")
    .filter(Boolean);
  if (!owner || !repo) return undefined;
  const repository = `${owner}/${repo}`.toLowerCase();
  if (!page) return { identifier: repository, resourceType: "repository" };
  if (page === "actions" && number === "runs" && /^\d+$/.test(runId ?? "")) {
    return {
      identifier: `workflow-run:${repository}:${runId}`,
      resourceType: "workflow_run",
    };
  }
  const resourceType = RESOURCE_PAGES.get(page);
  if (!resourceType || !number || !/^\d+$/.test(number)) return undefined;
  return { identifier: `${repository}#${number}`, resourceType };
}
