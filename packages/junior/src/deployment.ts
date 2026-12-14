import { randomUUID } from "node:crypto";
import { JUNIOR_VERSION } from "@/version";

export const JUNIOR_HEARTBEAT_ROUTE = "/api/internal/heartbeat";
export const JUNIOR_HEARTBEAT_CRON_SCHEDULE = "* * * * *";
export const JUNIOR_RETENTION_ROUTE = "/api/internal/retention";
// Retention is a dedicated daily bounded-batch cron, kept off the heartbeat
// repair loop; a purge failure must not touch execution or recovery paths.
export const JUNIOR_RETENTION_CRON_SCHEDULE = "0 4 * * *";
export const JUNIOR_AUTO_ARCHIVE_ROUTE = "/api/internal/auto-archive";
export const JUNIOR_AUTO_ARCHIVE_CRON_SCHEDULE = "17 * * * *";
export const JUNIOR_THREAD_WORK_CALLBACK_ROUTE = "/api/internal/agent/continue";
export const JUNIOR_PLUGIN_TASK_CALLBACK_ROUTE = "/api/internal/plugin/tasks";
export const JUNIOR_WORKSPACE_SNAPSHOT_JOB_CALLBACK_ROUTE =
  "/api/internal/workspace/snapshots";
export const JUNIOR_ARTIFACT_PUBLISH_CALLBACK_ROUTE =
  "/api/internal/artifacts/publishes";
export const JUNIOR_ARTIFACT_PREVIEW_REOPEN_CALLBACK_ROUTE =
  "/api/internal/artifacts/preview-reopens";
export const JUNIOR_CACHE_WARMUP_CALLBACK_ROUTE = "/api/internal/cache/warmups";
export const JUNIOR_CONTEXT_COMPACTION_CALLBACK_ROUTE =
  "/api/internal/context/compactions";
export const JUNIOR_TURN_WAKE_CALLBACK_ROUTE = "/api/internal/turn/wakes";
export const JUNIOR_TURN_ENDED_CALLBACK_ROUTE = "/api/internal/turn/ended";
export const JUNIOR_AUTOMATION_TURN_ENDED_CALLBACK_ROUTE =
  "/api/internal/automations/turn-ended";
export const JUNIOR_SLACK_TURN_ENDED_CALLBACK_ROUTE =
  "/api/internal/slack/turn-ended";
export const JUNIOR_SLACK_PASSIVE_ROUTE_CALLBACK_ROUTE =
  "/api/internal/slack/passive-route";
export const JUNIOR_ASSISTANT_THREAD_TITLE_CALLBACK_ROUTE =
  "/api/internal/slack/assistant-thread-title";
export const JUNIOR_TURN_END_TASKS_CALLBACK_ROUTE =
  "/api/internal/turn/end-tasks";
export const JUNIOR_DELIVERY_RETRY_CALLBACK_ROUTE =
  "/api/internal/delivery/retries";
export const LEGACY_JUNIOR_THREAD_WORK_FUNCTION =
  "api/internal/agent/continue.ts";

/**
 * One id per process. Fluid compute runs many invocations in one process, so
 * this shows which spans shared an instance.
 */
export const SERVICE_INSTANCE_ID = randomUUID();

type Env = Record<string, string | undefined>;

function toOptionalTrimmed(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

/**
 * Resolve the deployment version used for release and telemetry correlation.
 * Telemetry and build code call it before config loads, so it takes env.
 */
export function getDeploymentServiceVersion(env: Env): string | undefined {
  const configuredRelease = toOptionalTrimmed(env["SENTRY_RELEASE"]);
  if (configuredRelease) {
    return configuredRelease;
  }

  const deploymentRevision = toOptionalTrimmed(env["VERCEL_GIT_COMMIT_SHA"]);
  return deploymentRevision
    ? `${JUNIOR_VERSION}+${deploymentRevision}`
    : undefined;
}

/**
 * Resolve deployment-scoped telemetry attributes. Telemetry starts before
 * config loads, so it takes env.
 */
export function getDeploymentTelemetryAttributes(
  env: Env,
): Record<string, string> {
  const attributes: Record<string, string> = {};
  const serviceVersion = getDeploymentServiceVersion(env);
  const deploymentId = toOptionalTrimmed(env["VERCEL_DEPLOYMENT_ID"]);
  const region = toOptionalTrimmed(env["VERCEL_REGION"]);
  attributes["app.junior.version"] = JUNIOR_VERSION;
  attributes["service.instance.id"] = SERVICE_INSTANCE_ID;
  if (region) {
    attributes["cloud.region"] = region;
  }
  if (serviceVersion) {
    attributes["service.version"] = serviceVersion;
  }
  if (deploymentId) {
    attributes["deployment.id"] = deploymentId;
  }
  return attributes;
}
