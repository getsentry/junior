import type { EventInput } from "@sentry/junior-plugin-api";
import * as z from "zod";
import { gitHubWorkflowRunResource } from "../events/workflow-run.js";
import {
  gitHubCommitShaDataSchema,
  gitHubRepoDataSchema,
} from "../events/scope.js";
import {
  definedValues,
  gitHubEventKey,
  nonBlank,
  providerTime,
} from "./event-targets.js";

const workflowRunWebhookSchema = z.object({
  action: z.string(),
  repository: z.object({ full_name: z.string().min(1) }),
  workflow_run: z.object({
    conclusion: z.string().nullish(),
    head_branch: z.string().nullish(),
    head_sha: z.string().nullish(),
    html_url: z.string().optional(),
    id: z.number(),
    name: z.string().nullish(),
    path: z.string().nullish(),
    updated_at: z.string().nullish(),
  }),
});

const workflowRunEventDataSchema = z
  .object({
    commitSha: gitHubCommitShaDataSchema.optional(),
    conclusion: z.string().min(1).optional(),
    headBranch: z.string().min(1).optional(),
    repo: gitHubRepoDataSchema,
    url: z.string().min(1).optional(),
    workflowPath: z.string().min(1).optional(),
    workflowRunId: z.number(),
  })
  .strict();

export function normalizeWorkflowRunEvents(
  deliveryId: string,
  body: unknown,
): EventInput[] {
  const parsed = workflowRunWebhookSchema.safeParse(body);
  if (!parsed.success || parsed.data.action !== "completed") return [];
  const run = parsed.data.workflow_run;
  const repo = parsed.data.repository.full_name;
  const resource = gitHubWorkflowRunResource({ repo, runId: run.id });
  const eventType = "workflow_run.completed";
  const conclusion = nonBlank(run.conclusion);
  const name = nonBlank(run.name);
  return [
    {
      eventKey: gitHubEventKey(deliveryId, eventType),
      eventType,
      occurredAtMs: providerTime(run.updated_at) ?? Date.now(),
      identifier: resource.identifier,
      terminal: true,
      trustedSummary: `${resource.label} completed${conclusion ? ` with conclusion ${conclusion}` : ""}.`,
      data: workflowRunEventDataSchema.parse(
        definedValues({
          commitSha: run.head_sha ?? undefined,
          conclusion,
          headBranch: nonBlank(run.head_branch),
          repo,
          url: nonBlank(run.html_url),
          workflowPath: nonBlank(run.path),
          workflowRunId: run.id,
        }),
      ),
      ...(name ? { untrustedText: `Workflow: ${name}` } : undefined),
    },
  ];
}
