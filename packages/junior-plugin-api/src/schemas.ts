import * as z from "zod";

const slackTeamIdSchema = z.string().regex(/^T[A-Z0-9]+$/);
const slackChannelIdSchema = z.string().regex(/^(C|G|D)[A-Z0-9]+$/);
const localThreadIdSchema = z
  .string()
  .regex(/^local:[a-z0-9_-]+:[a-z0-9][a-z0-9_-]*$/);
export const actorUserIdSchema = z
  .string()
  .min(1)
  .refine(
    (value) => value === value.trim() && value.toLowerCase() !== "unknown",
  );
const exactActorUserIdSchema = actorUserIdSchema;

export const nonBlankStringSchema = z
  .string()
  .refine((value) => value.trim().length > 0);
const exactNonBlankStringSchema = nonBlankStringSchema.refine(
  (value) => value === value.trim(),
);

const baseLocationSchema = z
  .object({
    id: nonBlankStringSchema,
    provider: exactNonBlankStringSchema,
  })
  .strict();

export const slackLocationSchema = baseLocationSchema
  .extend({
    provider: z.literal("slack"),
    teamId: slackTeamIdSchema,
    channelId: slackChannelIdSchema,
    threadTs: exactNonBlankStringSchema.optional(),
  })
  .strict();

export const locationSchema = z.discriminatedUnion("provider", [
  slackLocationSchema,
]);

export const platformSchema = z.enum(["slack", "local"]);

export const sourceVisibilitySchema = z.enum(["public", "private"]);

export const destinationVisibilitySchema = z.enum(["public", "private"]);

const slackAddressSchema = z
  .object({
    platform: z.literal("slack"),
    teamId: slackTeamIdSchema.describe("Slack workspace ID, such as T123."),
    channelId: slackChannelIdSchema.describe(
      "Slack channel or DM ID, such as C123 or D123.",
    ),
    threadTs: exactNonBlankStringSchema
      .optional()
      .describe("Timestamp of the Slack thread. Absent for the channel."),
  })
  .strict();

export const slackDestinationSchema = slackAddressSchema;

export const localDestinationSchema = z
  .object({
    platform: z.literal("local"),
    conversationId: localThreadIdSchema,
  })
  .strict();

export const destinationSchema = z.discriminatedUnion("platform", [
  slackDestinationSchema,
  localDestinationSchema,
]);

export function exactDestinationKey(
  destination: z.output<typeof destinationSchema>,
): string {
  if (destination.platform === "local") {
    return `local:${destination.conversationId}`;
  }
  return `slack:${destination.teamId}:${destination.channelId}:${destination.threadTs ?? ""}`;
}

export const taskOutcomeSchema = z
  .object({
    action: z.literal("send_message"),
    destination: slackDestinationSchema,
  })
  .strict();

export const slackSourceSchema = z
  .object({
    kind: z.literal("slack"),
    teamId: slackTeamIdSchema,
    channelId: slackChannelIdSchema,
    visibility: sourceVisibilitySchema,
    messageTs: nonBlankStringSchema.optional(),
    threadTs: nonBlankStringSchema.optional(),
  })
  .strict();

export const localSourceSchema = z
  .object({
    kind: z.literal("local"),
    visibility: z.literal("private"),
    conversationId: localThreadIdSchema,
  })
  .strict();

export const webSourceSchema = z
  .object({
    kind: z.literal("web"),
    visibility: sourceVisibilitySchema,
    conversationId: exactNonBlankStringSchema,
  })
  .strict();

export const eventSourceSchema = z
  .object({
    kind: z.literal("event"),
    eventKey: exactNonBlankStringSchema,
    eventType: exactNonBlankStringSchema,
    identifier: exactNonBlankStringSchema,
    namespace: exactNonBlankStringSchema,
  })
  .strict();

const automationSourceFields = {
  automationId: exactNonBlankStringSchema.optional(),
  automationRunId: exactNonBlankStringSchema.optional(),
};

export const scheduledAutomationSourceSchema = z
  .object({
    kind: z.literal("scheduled_automation"),
    ...automationSourceFields,
  })
  .strict();

export const eventAutomationSourceSchema = z
  .object({
    kind: z.literal("event_automation"),
    ...automationSourceFields,
  })
  .strict();

export const pluginDispatchSourceSchema = z
  .object({ kind: z.literal("plugin_dispatch") })
  .strict();

export const parentMessageSourceSchema = z
  .object({
    kind: z.literal("parent_message"),
    parentConversationId: exactNonBlankStringSchema.optional(),
  })
  .strict();

const currentSourceSchema = z.discriminatedUnion("kind", [
  slackSourceSchema,
  localSourceSchema,
  webSourceSchema,
  eventSourceSchema,
  scheduledAutomationSourceSchema,
  eventAutomationSourceSchema,
  pluginDispatchSourceSchema,
  parentMessageSourceSchema,
]);

function normalizeStoredSource(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return value;
  }
  const source = value as Record<string, unknown>;
  if ("kind" in source) {
    const legacyKinds: Record<string, string> = {
      agent_invocation: "parent_message",
      event_task: "event_automation",
      resource_event: "event",
      scheduled_task: "scheduled_automation",
    };
    const kind =
      typeof source["kind"] === "string"
        ? legacyKinds[source["kind"]]
        : undefined;
    return kind ? { ...source, kind } : value;
  }
  if (
    source["platform"] !== "slack" &&
    source["platform"] !== "local" &&
    source["platform"] !== "web"
  ) {
    return value;
  }
  const { location: _location, platform: kind, ...fields } = source;
  return { ...fields, kind };
}

/*
 * TODO(dcramer): Remove stored Source normalization after deployed SQL, Redis,
 * queue, and OAuth values can only contain `kind` and no Location copy.
 */
export const sourceSchema = z.preprocess(
  normalizeStoredSource,
  currentSourceSchema,
);

export const pluginCredentialSubjectSchema = z.discriminatedUnion(
  "allowedWhen",
  [
    z
      .object({
        type: z.literal("user"),
        userId: exactActorUserIdSchema,
        allowedWhen: z.literal("private-direct-conversation"),
      })
      .strict(),
    z
      .object({
        type: z.literal("user"),
        userId: exactActorUserIdSchema,
        allowedWhen: z.literal("scheduled-automation"),
        taskId: exactNonBlankStringSchema,
      })
      .strict(),
  ],
);

const actorProfileSchema = {
  email: nonBlankStringSchema.optional(),
  fullName: nonBlankStringSchema.optional(),
  userId: exactActorUserIdSchema,
  userName: nonBlankStringSchema.optional(),
};

export const slackActorSchema = z
  .object({
    ...actorProfileSchema,
    platform: z.literal("slack"),
    teamId: slackTeamIdSchema,
  })
  .strict();

export const localActorSchema = z
  .object({
    ...actorProfileSchema,
    platform: z.literal("local"),
  })
  .strict();

export const webActorSchema = z
  .object({
    ...actorProfileSchema,
    platform: z.literal("web"),
  })
  .strict();

export const systemActorSchema = z
  .object({
    platform: z.literal("system"),
    name: exactActorUserIdSchema,
  })
  .strict();

/*
 * TODO(dcramer): Separate actor kind from provider platform. System actors
 * should not use `platform: "system"`.
 */
export const actorSchema = z.discriminatedUnion("platform", [
  slackActorSchema,
  localActorSchema,
  webActorSchema,
  systemActorSchema,
]);

export const identitySchema = z
  .object({
    displayName: nonBlankStringSchema.optional(),
    handle: nonBlankStringSchema.optional(),
    id: exactNonBlankStringSchema,
    provider: exactNonBlankStringSchema,
    providerSubjectId: exactNonBlankStringSchema,
    providerTenantId: exactNonBlankStringSchema.optional(),
  })
  .strict();

export const userSchema = z
  .object({
    displayName: nonBlankStringSchema.optional(),
    email: nonBlankStringSchema.max(320),
    id: exactNonBlankStringSchema,
    identities: z.array(identitySchema).max(100),
    isAdmin: z.literal(true).optional(),
  })
  .strict();

const dispatchMetadataSchema = z
  .record(z.string(), z.string())
  .superRefine((metadata, ctx) => {
    const entries = Object.entries(metadata);
    if (entries.length > 20) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Dispatch metadata has too many keys",
      });
      return;
    }
    for (const [key, value] of entries) {
      if (!key.trim()) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Dispatch metadata values must be strings",
          path: [key],
        });
        continue;
      }
      if (key.length > 128) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Dispatch metadata key exceeds the maximum length",
          path: [key],
        });
      }
      if (/[\r\n]/.test(key)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Dispatch metadata keys must be single-line strings",
          path: [key],
        });
      }
      if (/[\r\n]/.test(value)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Dispatch metadata values must be single-line strings",
          path: [key],
        });
      }
      if (value.length > 512) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Dispatch metadata value exceeds the maximum length",
          path: [key],
        });
      }
    }
  });

export const replyAttributionSchema = z
  .object({
    label: exactNonBlankStringSchema
      .pipe(z.string().max(48))
      .refine((value) => !/[\r\n]/.test(value)),
    detail: exactNonBlankStringSchema
      .pipe(z.string().max(128))
      .refine((value) => !/[\r\n]/.test(value))
      .optional(),
  })
  .strict();

const identityDispatchFields = {
  idempotencyKey: nonBlankStringSchema.pipe(z.string().max(512)),
  input: nonBlankStringSchema.pipe(z.string().max(32_000)),
};

export const identityDispatchOptionsSchema = z.union([
  z
    .object({
      ...identityDispatchFields,
      subjectId: exactNonBlankStringSchema.pipe(z.string().max(255)),
    })
    .strict(),
  z
    .object({
      ...identityDispatchFields,
      verifiedEmail: z.email().max(320),
    })
    .strict(),
]);

export const dispatchOptionsSchema = z
  .object({
    idempotencyKey: nonBlankStringSchema.pipe(z.string().max(512)),
    credentialSubject: pluginCredentialSubjectSchema.optional(),
    destination: slackDestinationSchema,
    destinationVisibility: destinationVisibilitySchema,
    input: nonBlankStringSchema.pipe(z.string().max(32_000)),
    metadata: dispatchMetadataSchema.optional(),
    replyAttribution: replyAttributionSchema.optional(),
    title: nonBlankStringSchema.pipe(z.string().max(200)).optional(),
  })
  .strict();
