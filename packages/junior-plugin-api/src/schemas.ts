import * as z from "zod";

const slackTeamIdSchema = z.string().regex(/^T[A-Z0-9]+$/);
const slackConversationIdSchema = z.string().regex(/^(C|G|D)[A-Z0-9]+$/);
const localConversationIdSchema = z
  .string()
  .regex(/^local:[a-z0-9_-]+:[a-z0-9][a-z0-9_-]*$/);
/** Exact non-blank actor user id that rejects the sentinel "unknown". */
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

/** Fields shared by every Location. */
const baseLocationSchema = z
  .object({
    /** Stable SQL identity used by Location configuration and reporting. */
    id: nonBlankStringSchema,
    provider: exactNonBlankStringSchema,
  })
  .strict();

/** Complete Slack Location associated with a Conversation. */
export const slackLocationSchema = baseLocationSchema
  .extend({
    provider: z.literal("slack"),
    teamId: slackTeamIdSchema,
    channelId: slackConversationIdSchema,
    threadTs: exactNonBlankStringSchema.optional(),
  })
  .strict();

/** Complete Location types supported by Junior. */
export const locationSchema = z.discriminatedUnion("provider", [
  slackLocationSchema,
]);

/** Runtime platform names supported by plugin public contracts. */
export const platformSchema = z.enum(["slack", "local"]);

/** Runtime source visibility visible to plugins. */
export const sourceVisibilitySchema = z.enum(["public", "private"]);

/** Provider-neutral visibility of a routed destination. */
export const destinationVisibilitySchema = z.enum(["public", "private"]);

const slackAddressSchema = z
  .object({
    platform: z.literal("slack"),
    teamId: slackTeamIdSchema.describe("Slack workspace ID, such as T123."),
    channelId: slackConversationIdSchema.describe(
      "Slack channel or DM ID, such as C123 or D123.",
    ),
    threadTs: exactNonBlankStringSchema
      .optional()
      .describe("Timestamp of the Slack thread. Absent for the channel."),
  })
  .strict();

/** Runtime-owned Slack address for routing future work or side effects. */
export const slackDestinationSchema = slackAddressSchema;

/** Runtime-owned local CLI conversation address. */
export const localDestinationSchema = z
  .object({
    platform: z.literal("local"),
    conversationId: localConversationIdSchema,
  })
  .strict();

/** Runtime-owned provider-neutral address for routing future work or side effects. */
export const destinationSchema = z.discriminatedUnion("platform", [
  slackDestinationSchema,
  localDestinationSchema,
]);

/**
 * The key of the exact place that a Destination names, such as one Slack
 * thread, so a message goes to each place once. A Slack thread and its
 * channel get different keys.
 */
export function exactDestinationKey(
  destination: z.output<typeof destinationSchema>,
): string {
  if (destination.platform === "local") {
    return `local:${destination.conversationId}`;
  }
  return `slack:${destination.teamId}:${destination.channelId}:${destination.threadTs ?? ""}`;
}

/** One visible effect after successful automated work. */
export const taskOutcomeSchema = z
  .object({
    action: z.literal("send_message"),
    destination: slackDestinationSchema,
  })
  .strict();

/** Runtime-owned Slack input Source. */
export const slackSourceSchema = z
  .object({
    kind: z.literal("slack"),
    teamId: slackTeamIdSchema,
    channelId: slackConversationIdSchema,
    visibility: sourceVisibilitySchema,
    messageTs: nonBlankStringSchema.optional(),
    threadTs: nonBlankStringSchema.optional(),
  })
  .strict();

/** Runtime-owned local CLI input Source. */
export const localSourceSchema = z
  .object({
    kind: z.literal("local"),
    visibility: z.literal("private"),
    conversationId: localConversationIdSchema,
  })
  .strict();

/** Runtime-owned dashboard input Source. */
export const webSourceSchema = z
  .object({
    kind: z.literal("web"),
    visibility: sourceVisibilitySchema,
    // Web can continue any existing conversation id, including Slack roots.
    conversationId: exactNonBlankStringSchema,
  })
  .strict();

/** Runtime-owned Event input Source. */
export const eventSourceSchema = z
  .object({
    kind: z.literal("event"),
    eventKey: exactNonBlankStringSchema,
    eventType: exactNonBlankStringSchema,
    identifier: exactNonBlankStringSchema,
    namespace: exactNonBlankStringSchema,
  })
  .strict();

// Stored automation Sources from before these fields existed omit them.
const automationSourceFields = {
  automationId: exactNonBlankStringSchema.optional(),
  automationRunId: exactNonBlankStringSchema.optional(),
};

/** Runtime-owned Scheduled automation input Source. */
export const scheduledAutomationSourceSchema = z
  .object({
    kind: z.literal("scheduled_automation"),
    ...automationSourceFields,
  })
  .strict();

/** Runtime-owned Event automation input Source. */
export const eventAutomationSourceSchema = z
  .object({
    kind: z.literal("event_automation"),
    ...automationSourceFields,
  })
  .strict();

/** Runtime-owned Plugin dispatch input Source. */
export const pluginDispatchSourceSchema = z
  .object({ kind: z.literal("plugin_dispatch") })
  .strict();

/** Runtime-owned Source of a parent agent's task or message to a child agent. */
export const parentMessageSourceSchema = z
  .object({
    kind: z.literal("parent_message"),
    // The parent Conversation that sent it. Sources that main stored omit it.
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

/** Runtime-owned input Source. Stored `platform` and Location fields normalize on read. */
// TODO(dcramer): Remove stored Source normalization after deployed SQL, Redis,
// queue, and OAuth values can only contain `kind` and no Location copy.
export const sourceSchema = z.preprocess(
  normalizeStoredSource,
  currentSourceSchema,
);

/** Stable user credential subject shape accepted from plugins. */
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

/** Shared exact actor profile fields for platform-scoped actors. */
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

// TODO(dcramer): Separate actor kind from provider platform.
// System actors should not use `platform: "system"`.
/** Runtime-provided actor identity visible to plugin hooks. */
export const actorSchema = z.discriminatedUnion("platform", [
  slackActorSchema,
  localActorSchema,
  webActorSchema,
  systemActorSchema,
]);

/** Core-owned provider account linked to a user when verified. */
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

/** Core-owned person with every linked provider identity. */
export const userSchema = z
  .object({
    displayName: nonBlankStringSchema.optional(),
    email: nonBlankStringSchema.max(320),
    id: exactNonBlankStringSchema,
    identities: z.array(identitySchema).max(100),
    /** True only for Junior admins. Missing means not an admin. */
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

/** Compact destination-visible context explaining what produced a reply. */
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

/**
 * Plugin request to start work for one person. `input` becomes that person's
 * first Message in a new public Conversation, so it must be what they asked
 * for, not text that someone else wrote. Name the person by exactly one of:
 *
 * - `subjectId`: the provider account id that the OAuth account-linking flow
 *   stored. Core binds the provider to the calling plugin.
 * - `verifiedEmail`: an address that the plugin proved this person sent from,
 *   such as the From address of an email that passed DMARC. Never an address
 *   that only appears in content.
 */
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

/** Plugin dispatch request accepted by Junior core. */
export const dispatchOptionsSchema = z
  .object({
    idempotencyKey: nonBlankStringSchema.pipe(z.string().max(512)),
    credentialSubject: pluginCredentialSubjectSchema.optional(),
    destination: slackDestinationSchema,
    destinationVisibility: destinationVisibilitySchema,
    input: nonBlankStringSchema.pipe(z.string().max(32_000)),
    metadata: dispatchMetadataSchema.optional(),
    replyAttribution: replyAttributionSchema.optional(),
    /** Saved title. Title generation runs only when it is omitted. */
    title: nonBlankStringSchema.pipe(z.string().max(200)).optional(),
  })
  .strict();
