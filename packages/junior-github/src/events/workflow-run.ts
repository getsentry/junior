import type { SubscribableResource } from "@sentry/junior-plugin-api";

export const GITHUB_WORKFLOW_RUN_EVENTS = ["workflow_run.completed"] as const;

export const GITHUB_WORKFLOW_RUN_IDENTIFIER = {
  format: "workflow-run:owner/repo:<run-id>",
  pattern: String.raw`^workflow-run:[^\s/:#]+\/[^\s/:#]+:\d+$`,
};

export function gitHubWorkflowRunResource(input: {
  repo: string;
  runId: number | string;
}): Pick<SubscribableResource, "label" | "namespace" | "identifier"> {
  const repo = input.repo.toLowerCase();
  return {
    label: `GitHub Actions run ${input.runId} in ${repo}`,
    namespace: "github",
    identifier: `workflow-run:${repo}:${input.runId}`,
  };
}
