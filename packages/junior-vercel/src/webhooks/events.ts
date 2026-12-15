import type { EventInput } from "@sentry/junior-plugin-api";
import * as z from "zod";
import { vercelProjectIdSchema } from "../project.js";
import {
  VERCEL_DEPLOYMENT_EVENTS,
  VERCEL_DEPLOYMENT_TARGETS,
  vercelDeploymentResource,
  type VercelDeploymentTarget,
} from "../events/deployment.js";

const deploymentIdSchema = z.string().regex(/^dpl_[A-Za-z0-9]+$/);
const commitShaSchema = z
  .string()
  .regex(/^[0-9a-f]{40}$/i)
  .transform((sha) => sha.toLowerCase());

const deploymentTargetSchema = z
  .string()
  .nullable()
  .transform((target) => target ?? "preview")
  .pipe(z.enum(VERCEL_DEPLOYMENT_TARGETS));

const metaCommitShaSchema = commitShaSchema.optional().catch(undefined);

const deploymentMetaSchema = z
  .object({
    githubCommitSha: metaCommitShaSchema,
    gitlabCommitSha: metaCommitShaSchema,
    bitbucketCommitSha: metaCommitShaSchema,
    gitCommitSha: metaCommitShaSchema,
  })
  .transform((meta) => ({
    commitSha:
      meta.githubCommitSha ??
      meta.gitlabCommitSha ??
      meta.bitbucketCommitSha ??
      meta.gitCommitSha,
  }));

const webhookEnvelopeSchema = z.object({
  createdAt: z.number().finite(),
  id: z.string().min(1),
  payload: z.unknown(),
  type: z.enum(VERCEL_DEPLOYMENT_EVENTS),
});

const deploymentPayloadSchema = z
  .object({
    deployment: z.object({
      id: deploymentIdSchema,
      meta: deploymentMetaSchema,
    }),
    project: z.object({
      id: vercelProjectIdSchema,
    }),
    target: deploymentTargetSchema,
  })
  .transform((payload) => ({
    commitSha: payload.deployment.meta.commitSha,
    deploymentId: payload.deployment.id,
    projectId: payload.project.id,
    target: payload.target,
  }));

const deploymentEventDataSchema = z
  .object({
    projectId: vercelProjectIdSchema,
    deploymentId: deploymentIdSchema,
    target: z.enum(VERCEL_DEPLOYMENT_TARGETS),
    commitSha: commitShaSchema.optional(),
  })
  .strict();

const DEPLOYMENT_OUTCOMES = {
  "deployment.succeeded": "succeeded",
  "deployment.error": "failed",
  "deployment.canceled": "was canceled",
} satisfies Record<(typeof VERCEL_DEPLOYMENT_EVENTS)[number], string>;

function deploymentTargets(input: {
  commitSha?: string | undefined;
  projectId: string;
  target: VercelDeploymentTarget;
}) {
  const targets = [
    {
      completeOnTerminalEvent: false,
      resource: vercelDeploymentResource({
        projectId: input.projectId,
      }),
    },
    {
      completeOnTerminalEvent: false,
      resource: vercelDeploymentResource({
        projectId: input.projectId,
        target: input.target,
      }),
    },
  ];
  if (input.commitSha) {
    targets.push({
      completeOnTerminalEvent: true,
      resource: vercelDeploymentResource({
        commitSha: input.commitSha,
        projectId: input.projectId,
        target: input.target,
      }),
    });
  }
  return targets;
}

export function normalizeVercelEvents(args: { body: unknown }): EventInput[] {
  const envelope = webhookEnvelopeSchema.safeParse(args.body);
  if (!envelope.success) return [];
  const payload = deploymentPayloadSchema.safeParse(envelope.data.payload);
  if (!payload.success) return [];

  const eventType = envelope.data.type;
  const { commitSha, deploymentId, projectId, target } = payload.data;
  const data = deploymentEventDataSchema.parse({
    projectId,
    deploymentId,
    target,
    ...(commitSha ? { commitSha } : undefined),
  });

  return deploymentTargets({ commitSha, projectId, target }).map(
    ({ completeOnTerminalEvent, resource }): EventInput => ({
      data,
      eventKey: `vercel:${envelope.data.id}:${eventType}`,
      eventType,
      identifier: resource.identifier,
      objectType: "deployment",
      occurredAtMs: envelope.data.createdAt,
      ...(completeOnTerminalEvent ? { terminal: true } : undefined),
      trustedSummary: `${resource.label} (${deploymentId}) ${DEPLOYMENT_OUTCOMES[eventType]}.`,
    }),
  );
}
