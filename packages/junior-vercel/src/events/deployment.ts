import {
  eventMatchFieldsSchema,
  type SubscribableResource,
} from "@sentry/junior-plugin-api";

export const VERCEL_DEPLOYMENT_EVENTS = [
  "deployment.succeeded",
  "deployment.error",
  "deployment.canceled",
] as const;

export const VERCEL_DEPLOYMENT_SUGGESTED_EVENTS = [
  "deployment.succeeded",
  "deployment.error",
  "deployment.canceled",
];

export const VERCEL_DEPLOYMENT_TARGETS = [
  "preview",
  "production",
  "staging",
] as const;

export type VercelDeploymentTarget = (typeof VERCEL_DEPLOYMENT_TARGETS)[number];

export const VERCEL_DEPLOYMENT_MATCH_FIELDS = eventMatchFieldsSchema.parse({
  projectId: {
    kind: "string",
    description: "Vercel project id, such as prj_abc123",
    events: [...VERCEL_DEPLOYMENT_EVENTS],
  },
  deploymentId: {
    kind: "string",
    description: "Vercel deployment id, such as dpl_abc123",
    events: [...VERCEL_DEPLOYMENT_EVENTS],
  },
  target: {
    kind: "string",
    description: "where Vercel deployed: preview, production, or staging",
    enum: [...VERCEL_DEPLOYMENT_TARGETS],
    events: [...VERCEL_DEPLOYMENT_EVENTS],
  },
  commitSha: {
    kind: "string",
    case: "lower",
    description:
      "full lowercase Git commit SHA of the deployment, when it came from a Git commit",
    events: [...VERCEL_DEPLOYMENT_EVENTS],
  },
});

export function vercelDeploymentResource(input: {
  commitSha?: string | undefined;
  projectId: string;
  target?: VercelDeploymentTarget | undefined;
}): Pick<SubscribableResource, "label" | "namespace" | "identifier"> {
  const commitSha = input.commitSha?.toLowerCase();
  const target = input.target;
  const parts = [input.projectId];
  if (target) parts.push(target);
  if (commitSha) parts.push(commitSha);

  let label: string;
  if (target && commitSha) {
    label = `Vercel ${target} deployment for ${input.projectId} at ${commitSha.slice(0, 12)}`;
  } else if (target) {
    label = `Vercel ${target} deployments for ${input.projectId}`;
  } else {
    label = `Vercel deployments for ${input.projectId}`;
  }

  return {
    label,
    namespace: "vercel",
    identifier: parts.join(":"),
  };
}

export function vercelDeploymentSubscribable(input: {
  canSubscribe: boolean;
  commitSha?: string | undefined;
  projectId: string;
  target?: VercelDeploymentTarget | undefined;
}): SubscribableResource | undefined {
  if (!input.canSubscribe) return undefined;
  if (input.commitSha && !input.target) return undefined;
  return {
    ...vercelDeploymentResource(input),
    match: {
      project_id: input.projectId,
      ...(input.target ? { target: input.target } : undefined),
      ...(input.commitSha
        ? { commit_sha: input.commitSha.toLowerCase() }
        : undefined),
    },
    suggested_events: VERCEL_DEPLOYMENT_SUGGESTED_EVENTS,
    supported_events: [...VERCEL_DEPLOYMENT_EVENTS],
    type: "deployment",
  };
}
