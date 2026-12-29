import * as acp from "@agentclientprotocol/sdk";
import * as z from "zod";
import { threadTitleSchema } from "../../threads/schema/title";

const ACP_SESSION_ID_PATTERN = /^local:acp:[a-f0-9]{32}$/;
const metaSchema = z.record(z.string(), z.unknown()).nullable();
const jsonRpcIdSchema = z.union([z.string(), z.number().finite(), z.null()]);

export const SESSION_HEADER_METHODS = new Set<string>([
  acp.methods.agent.session.cancel,
  acp.methods.agent.session.close,
  acp.methods.agent.session.load,
  acp.methods.agent.session.prompt,
  acp.methods.agent.session.resume,
  acp.methods.agent.session.setConfigOption,
  acp.methods.agent.session.setMode,
  acp.methods.agent.session.setTitle,
]);

export const acpConnectionIdSchema = z.string().uuid();
export const acpSessionIdSchema = z.string().regex(ACP_SESSION_ID_PATTERN);

export const acpCallSchema = z.object({
  error: z.never().optional(),
  id: jsonRpcIdSchema.optional(),
  jsonrpc: z.literal("2.0"),
  method: z.string().min(1),
  params: z.unknown().optional(),
  result: z.never().optional(),
});

const jsonRpcErrorSchema = z
  .object({
    code: z.number().int(),
    data: z.unknown().optional(),
    message: z.string(),
  })
  .strict();

export const acpResponseSchema = z.union([
  z.object({
    error: z.never().optional(),
    id: jsonRpcIdSchema,
    jsonrpc: z.literal("2.0"),
    method: z.never().optional(),
    result: z.unknown(),
  }),
  z.object({
    error: jsonRpcErrorSchema,
    id: jsonRpcIdSchema,
    jsonrpc: z.literal("2.0"),
    method: z.never().optional(),
    result: z.never().optional(),
  }),
]);

export const acpInboundMessageSchema = z.union([
  acpCallSchema,
  acpResponseSchema,
]);

export const initializeParamsSchema = z.object({
  protocolVersion: z.number().int().min(0).max(65_535),
});

const urlElicitationSchema = z.object({
  elicitation: z.object({ url: z.object({}) }),
});
const urlElicitationParamsSchema = z.union([
  z.object({ clientCapabilities: urlElicitationSchema }),
  z.object({ capabilities: urlElicitationSchema }),
]);

export function supportsUrlElicitation(initializeParams: unknown): boolean {
  return urlElicitationParamsSchema.safeParse(initializeParams).success;
}

const clientNameSchema = z.union([
  z
    .object({ clientInfo: z.object({ name: z.string() }) })
    .transform(({ clientInfo }) => clientInfo.name),
  z
    .object({ info: z.object({ name: z.string() }) })
    .transform(({ info }) => info.name),
]);

export function initializeClientName(
  initializeParams: unknown,
): string | undefined {
  return clientNameSchema.safeParse(initializeParams).data?.slice(0, 100);
}

export const authenticateParamsSchema = z
  .object({
    _meta: metaSchema.optional(),
    methodId: z.string().min(1),
  })
  .strict();

export const newSessionParamsSchema = z
  .object({
    _meta: metaSchema.optional(),
    additionalDirectories: z.array(z.string()).optional(),
    cwd: z.string().min(1),
    mcpServers: z.array(z.unknown()),
  })
  .strict();

export const loadSessionParamsSchema = newSessionParamsSchema.extend({
  sessionId: acpSessionIdSchema,
});

export const resumeSessionParamsSchema = loadSessionParamsSchema.partial({
  mcpServers: true,
});

export const listSessionsParamsSchema = z.strictObject({
  _meta: metaSchema.optional(),
  cursor: z.string().nullable().optional(),
  cwd: z.string().min(1).nullable().optional(),
});

export const setTitleParamsSchema = z.strictObject({
  _meta: metaSchema.optional(),
  sessionId: acpSessionIdSchema,
  title: z
    .string()
    .transform((title) => title.replace(/\s+/g, " "))
    .pipe(threadTitleSchema),
});

export const ACP_MODEL_ID = "junior";

export const setConfigOptionParamsSchema = z.strictObject({
  _meta: metaSchema.optional(),
  sessionId: acpSessionIdSchema,
  configId: z.literal("model"),
  type: z.literal("select").optional(),
  value: z.literal(ACP_MODEL_ID),
});

const annotationsSchema = z
  .object({
    _meta: metaSchema.optional(),
    audience: z
      .array(z.enum(["assistant", "user"]))
      .nullable()
      .optional(),
    lastModified: z.string().nullable().optional(),
    priority: z.number().finite().nullable().optional(),
  })
  .strict();

const textContentBlockSchema = z
  .object({
    _meta: metaSchema.optional(),
    annotations: annotationsSchema.nullable().optional(),
    text: z.string(),
    type: z.literal("text"),
  })
  .strict();

const imageContentBlockSchema = z.strictObject({
  _meta: metaSchema.optional(),
  annotations: annotationsSchema.nullable().optional(),
  data: z.string().min(1),
  mimeType: z.string(),
  type: z.literal("image"),
  uri: z.string().nullable().optional(),
});

const resourceLinkContentBlockSchema = z
  .object({
    _meta: metaSchema.optional(),
    annotations: annotationsSchema.nullable().optional(),
    description: z.string().nullable().optional(),
    mimeType: z.string().nullable().optional(),
    name: z.string(),
    size: z.number().finite().nullable().optional(),
    title: z.string().nullable().optional(),
    type: z.literal("resource_link"),
    uri: z.string(),
  })
  .strict();

export const promptParamsSchema = z
  .object({
    _meta: metaSchema.optional(),
    prompt: z.array(
      z.discriminatedUnion("type", [
        textContentBlockSchema,
        imageContentBlockSchema,
        resourceLinkContentBlockSchema,
      ]),
    ),
    sessionId: acpSessionIdSchema,
  })
  .strict();

export const cancelParamsSchema = z
  .object({
    _meta: metaSchema.optional(),
    sessionId: acpSessionIdSchema,
  })
  .strict();

export const elicitationAcceptedSchema = z.object({
  result: z.object({ action: z.literal("accept") }),
});

export type AcpCall = z.output<typeof acpCallSchema>;
export type AcpResponse = z.output<typeof acpResponseSchema>;
export type PromptParams = z.output<typeof promptParamsSchema>;
export type CancelParams = z.output<typeof cancelParamsSchema>;
