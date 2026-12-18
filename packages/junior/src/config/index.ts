import * as z from "zod";
import { aiGatewaySchema, readAiGatewayEnv } from "@/config/ai-gateway";
import {
  attachmentStorageEnvNames,
  attachmentStorageSchema,
  readAttachmentStorage,
} from "@/config/attachments";
import {
  botEnvNames,
  botSchema,
  deriveBot,
  limitsSchema,
  readBotEnv,
} from "@/config/bot";
import { configDefaultsSchema } from "@/config/config-defaults";
import { dashboardSchema } from "@/config/dashboard";
import {
  deploymentSchema,
  deriveDeployment,
  readDeploymentEnv,
} from "@/config/deployment";
import {
  ENCRYPTION_KEYS_HINT,
  encryptionEnvNames,
  encryptionSchema,
  readEncryption,
} from "@/config/encryption";
import { developmentSchema, readDevelopmentEnv } from "@/config/development";
import { eventEmbeddingsSchema } from "@/config/event-embeddings";
import { experimentalSchema } from "@/config/experimental";
import type { Env } from "@/config/fields";
import {
  functionMaxDurationSecondsSchema,
  resolveThreadWorkSoftYieldAfterMs,
} from "@/config/function-duration";
import {
  killSwitchEnvNames,
  killSwitchFields,
  readKillSwitchesEnv,
} from "@/config/kill-switches";
import { mcpGatewaySchema } from "@/config/mcp-gateway";
import { memorySchema, readMemoryEnv } from "@/config/memory";
import { pluginEnvSchema, readPluginEnv } from "@/config/plugin-env";
import { queueEnvNames, queueSchema, readQueueEnv } from "@/config/queue";
import {
  readSandboxEnv,
  sandboxEnvNames,
  sandboxSchema,
} from "@/config/sandbox";
import { readSecretsEnv, secretsSchema } from "@/config/secrets";
import { readSignInEnv, signInSchema } from "@/config/sign-in";
import { readSkillsEnv, skillsSchema } from "@/config/skills";
import { readSlackEnv, slackEnvNames, slackSchema } from "@/config/slack";
import { deriveSql, readSqlEnv, sqlEnvNames, sqlSchema } from "@/config/sql";
import { readStateEnv, stateEnvNames, stateSchema } from "@/config/state";
import { deriveTrust, trustSchema } from "@/config/trust";
import { readWebPushEnv, webPushSchema } from "@/config/web-push";
import { apnsSchema, readApnsEnv } from "@/config/apns";
import { artifactsSchema, readArtifactsEnv } from "@/config/artifacts";

const configObjectSchema = z.strictObject({
  aiGateway: aiGatewaySchema,
  apns: apnsSchema,
  artifacts: artifactsSchema,
  attachmentStorage: attachmentStorageSchema.default({
    provider: "vercel-blob",
  }),
  bot: botSchema.prefault({}),
  configDefaults: configDefaultsSchema,
  dashboard: dashboardSchema,
  deployment: deploymentSchema,
  development: developmentSchema,
  eventEmbeddings: eventEmbeddingsSchema,
  experimental: experimentalSchema,
  mcpGateway: mcpGatewaySchema,
  memory: memorySchema,
  pluginEnv: pluginEnvSchema,
  queue: queueSchema,
  functionMaxDurationSeconds: functionMaxDurationSecondsSchema,
  limits: limitsSchema.optional(),
  ...killSwitchFields,
  encryption: encryptionSchema,
  secrets: secretsSchema,
  signIn: signInSchema,
  webPush: webPushSchema,
  sql: sqlSchema,
  slack: slackSchema,
  sandbox: sandboxSchema,
  skills: skillsSchema,
  state: stateSchema,
  trust: trustSchema,
});

const configSchema = configObjectSchema.transform(derive);

function derive({
  limits = {},
  ...config
}: z.output<typeof configObjectSchema>) {
  const { bot, deployment, functionMaxDurationSeconds, signIn, sql, trust } =
    config;
  return {
    ...config,
    bot: deriveBot(bot, limits, functionMaxDurationSeconds),
    deployment: deriveDeployment(deployment),
    threadWorkSoftYieldAfterMs: resolveThreadWorkSoftYieldAfterMs(
      functionMaxDurationSeconds,
    ),
    sql: deriveSql(sql),
    trust: deriveTrust(trust, signIn.allowedDomains),
  };
}

type DeepPartial<T> = T extends readonly unknown[]
  ? T
  : T extends object
    ? { [K in keyof T]?: DeepPartial<T[K]> }
    : T;

export type JuniorConfig = z.output<typeof configSchema>;
export type ConfigInput = DeepPartial<z.input<typeof configSchema>>;
export type AttachmentStorageConfig = JuniorConfig["attachmentStorage"];
export type S3StorageConfig = Extract<
  AttachmentStorageConfig,
  { provider: "s3" }
>["s3"];
export type EncryptionConfig = JuniorConfig["encryption"];

const ENV_NAMES: Record<string, string> = {
  ...botEnvNames,
  ...attachmentStorageEnvNames,
  ...queueEnvNames,
  ...killSwitchEnvNames,
  ...encryptionEnvNames,
  ...sqlEnvNames,
  ...slackEnvNames,
  ...sandboxEnvNames,
  ...stateEnvNames,
};

function readEnv(env: Env): ConfigInput {
  return {
    aiGateway: readAiGatewayEnv(env),
    apns: readApnsEnv(env),
    artifacts: readArtifactsEnv(env),
    attachmentStorage: readAttachmentStorage(env),
    bot: readBotEnv(env),
    deployment: readDeploymentEnv(env),
    development: readDevelopmentEnv(env),
    memory: readMemoryEnv(env),
    pluginEnv: readPluginEnv(env),
    queue: readQueueEnv(env),
    ...readKillSwitchesEnv(env),
    encryption: readEncryption(env),
    secrets: readSecretsEnv(env),
    signIn: readSignInEnv(env),
    webPush: readWebPushEnv(env),
    sql: readSqlEnv(env),
    slack: readSlackEnv(env),
    sandbox: readSandboxEnv(env),
    skills: readSkillsEnv(env),
    state: readStateEnv(env),
  };
}

const plainObjectSchema = z.record(z.string(), z.unknown());

function mergeConfig(a: unknown, b: unknown): unknown {
  if (b === undefined) {
    return a;
  }
  const left = plainObjectSchema.safeParse(a);
  const right = plainObjectSchema.safeParse(b);
  if (
    !left.success ||
    !right.success ||
    (right.data["provider"] !== undefined &&
      right.data["provider"] !== left.data["provider"])
  ) {
    return b;
  }
  const merged: Record<string, unknown> = {};
  for (const key of new Set([
    ...Object.keys(left.data),
    ...Object.keys(right.data),
  ])) {
    const value = mergeConfig(left.data[key], right.data[key]);
    if (value !== undefined) {
      merged[key] = value;
    }
  }
  return merged;
}

function valueAt(input: unknown, path: readonly PropertyKey[]): unknown {
  let value = input;
  for (const key of path) {
    const object = plainObjectSchema.safeParse(value);
    if (!object.success || typeof key === "symbol") {
      return undefined;
    }
    value = object.data[String(key)];
  }
  return value;
}

function envNameFor(path: readonly PropertyKey[]): string | undefined {
  const keys = path.filter((key) => typeof key === "string");
  for (let length = keys.length; length > 0; length--) {
    const envName = ENV_NAMES[keys.slice(0, length).join(".")];
    if (envName) {
      return envName;
    }
  }
  return undefined;
}

function formatIssue(input: unknown, issue: z.core.$ZodIssue): string {
  if (issue.code === "custom" && issue.params?.["option"] === true) {
    return issue.message;
  }
  const path = issue.path.map(String).join(".");
  const envName = envNameFor(issue.path);
  if (
    issue.code === "invalid_type" &&
    valueAt(input, issue.path) === undefined
  ) {
    const required = `${envName ?? path} is required`;
    return path === "encryption"
      ? `${required}. ${ENCRYPTION_KEYS_HINT}`
      : required;
  }
  return `${envName ? `${path} (${envName})` : path}: ${issue.message}`;
}

export function loadConfig({
  env = {},
  options = {},
}: { env?: Env; options?: ConfigInput } = {}): JuniorConfig {
  const input = mergeConfig(readEnv(env), options);
  const result = configSchema.safeParse(input);
  if (!result.success) {
    throw new Error(
      result.error.issues.map((issue) => formatIssue(input, issue)).join("; "),
    );
  }
  return result.data;
}
