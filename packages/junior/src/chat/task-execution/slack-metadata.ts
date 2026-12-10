// The Slack message and thread that the mailbox stores for a Slack input,
// as the Chat SDK serializes them. Main's Slack worker and core's Slack
// ingress both read it.
import {
  type SerializedMessage,
  type SerializedThread as SerializedSlackThread,
} from "chat";
import * as z from "zod";
import { isEncryptedSecret } from "@/chat/encryption/secret";
import { objectTypeSchema } from "@sentry/junior-plugin-api";
import type { SlackInstallationContext } from "@/chat/slack/adapter-context";
import type { AgentInput } from "@/chat/task-execution/store";

const slackConversationRouteSchema = z.enum(["mention", "subscribed"]);
export type SlackConversationRoute = z.output<
  typeof slackConversationRouteSchema
>;

const serializedDateSchema = z.iso.datetime();
const mdastPointSchema = z
  .object({
    column: z.number().int().positive(),
    line: z.number().int().positive(),
    offset: z.number().int().nonnegative().optional(),
  })
  .strict();
const mdastPositionSchema = z
  .object({
    end: mdastPointSchema,
    start: mdastPointSchema,
  })
  .strict();

function isOptionalNullableString(value: unknown): boolean {
  return value === undefined || value === null || typeof value === "string";
}

function isOptionalNullableBoolean(value: unknown): boolean {
  return value === undefined || value === null || typeof value === "boolean";
}

function hasValidMdastBase(
  node: Record<string, unknown>,
  fields: readonly string[],
): boolean {
  const allowed = new Set(["data", "position", "type", ...fields]);
  return (
    Object.keys(node).every((key) => allowed.has(key)) &&
    (node["data"] === undefined ||
      (typeof node["data"] === "object" &&
        node["data"] !== null &&
        !Array.isArray(node["data"]))) &&
    (node["position"] === undefined ||
      mdastPositionSchema.safeParse(node["position"]).success)
  );
}

const mdastPhrasingTypes = new Set([
  "break",
  "delete",
  "emphasis",
  "footnoteReference",
  "html",
  "image",
  "imageReference",
  "inlineCode",
  "link",
  "linkReference",
  "strong",
  "text",
]);
const mdastBlockOrDefinitionTypes = new Set([
  "blockquote",
  "code",
  "definition",
  "footnoteDefinition",
  "heading",
  "html",
  "list",
  "paragraph",
  "table",
  "thematicBreak",
]);
const mdastListItemTypes = new Set(["listItem"]);
const mdastTableCellTypes = new Set(["tableCell"]);
const mdastTableRowTypes = new Set(["tableRow"]);

function hasMdastChildren(
  node: Record<string, unknown>,
  allowedTypes?: ReadonlySet<string>,
): boolean {
  return (
    Array.isArray(node["children"]) &&
    node["children"].every(
      (child) =>
        isFormattedContentNode(child) &&
        (!allowedTypes ||
          (typeof child === "object" &&
            child !== null &&
            !Array.isArray(child) &&
            allowedTypes.has(String((child as { type?: unknown }).type)))),
    )
  );
}

/** Validate every supported mdast node before restoring a serialized message. */
function isFormattedContentNode(value: unknown): boolean {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const node = value as Record<string, unknown>;
  switch (node["type"]) {
    case "break":
    case "thematicBreak":
      return hasValidMdastBase(node, []);
    case "html":
    case "inlineCode":
    case "text":
    case "yaml":
      return (
        hasValidMdastBase(node, ["value"]) && typeof node["value"] === "string"
      );
    case "code":
      return (
        hasValidMdastBase(node, ["lang", "meta", "value"]) &&
        typeof node["value"] === "string" &&
        isOptionalNullableString(node["lang"]) &&
        isOptionalNullableString(node["meta"])
      );
    case "delete":
    case "emphasis":
    case "paragraph":
    case "strong":
    case "tableCell":
      return (
        hasValidMdastBase(node, ["children"]) &&
        hasMdastChildren(node, mdastPhrasingTypes)
      );
    case "blockquote":
      return (
        hasValidMdastBase(node, ["children"]) &&
        hasMdastChildren(node, mdastBlockOrDefinitionTypes)
      );
    case "tableRow":
      return (
        hasValidMdastBase(node, ["children"]) &&
        hasMdastChildren(node, mdastTableCellTypes)
      );
    case "heading":
      return (
        hasValidMdastBase(node, ["children", "depth"]) &&
        hasMdastChildren(node, mdastPhrasingTypes) &&
        Number.isInteger(node["depth"]) &&
        Number(node["depth"]) >= 1 &&
        Number(node["depth"]) <= 6
      );
    case "list":
      return (
        hasValidMdastBase(node, ["children", "ordered", "spread", "start"]) &&
        hasMdastChildren(node, mdastListItemTypes) &&
        isOptionalNullableBoolean(node["ordered"]) &&
        isOptionalNullableBoolean(node["spread"]) &&
        (node["start"] === undefined ||
          node["start"] === null ||
          (typeof node["start"] === "number" && Number.isFinite(node["start"])))
      );
    case "listItem":
      return (
        hasValidMdastBase(node, ["checked", "children", "spread"]) &&
        hasMdastChildren(node, mdastBlockOrDefinitionTypes) &&
        isOptionalNullableBoolean(node["checked"]) &&
        isOptionalNullableBoolean(node["spread"])
      );
    case "table":
      return (
        hasValidMdastBase(node, ["align", "children"]) &&
        hasMdastChildren(node, mdastTableRowTypes) &&
        (node["align"] === undefined ||
          node["align"] === null ||
          (Array.isArray(node["align"]) &&
            node["align"].every(
              (align) =>
                align === null ||
                align === "center" ||
                align === "left" ||
                align === "right",
            )))
      );
    case "definition":
      return (
        hasValidMdastBase(node, ["identifier", "label", "title", "url"]) &&
        typeof node["identifier"] === "string" &&
        typeof node["url"] === "string" &&
        isOptionalNullableString(node["label"]) &&
        isOptionalNullableString(node["title"])
      );
    case "footnoteDefinition":
      return (
        hasValidMdastBase(node, ["children", "identifier", "label"]) &&
        hasMdastChildren(node, mdastBlockOrDefinitionTypes) &&
        typeof node["identifier"] === "string" &&
        isOptionalNullableString(node["label"])
      );
    case "footnoteReference":
      return (
        hasValidMdastBase(node, ["identifier", "label"]) &&
        typeof node["identifier"] === "string" &&
        isOptionalNullableString(node["label"])
      );
    case "image":
      return (
        hasValidMdastBase(node, ["alt", "title", "url"]) &&
        typeof node["url"] === "string" &&
        isOptionalNullableString(node["alt"]) &&
        isOptionalNullableString(node["title"])
      );
    case "imageReference":
      return (
        hasValidMdastBase(node, [
          "alt",
          "identifier",
          "label",
          "referenceType",
        ]) &&
        typeof node["identifier"] === "string" &&
        isOptionalNullableString(node["alt"]) &&
        isOptionalNullableString(node["label"]) &&
        (node["referenceType"] === "collapsed" ||
          node["referenceType"] === "full" ||
          node["referenceType"] === "shortcut")
      );
    case "link":
      return (
        hasValidMdastBase(node, ["children", "title", "url"]) &&
        hasMdastChildren(node, mdastPhrasingTypes) &&
        typeof node["url"] === "string" &&
        isOptionalNullableString(node["title"])
      );
    case "linkReference":
      return (
        hasValidMdastBase(node, [
          "children",
          "identifier",
          "label",
          "referenceType",
        ]) &&
        hasMdastChildren(node, mdastPhrasingTypes) &&
        typeof node["identifier"] === "string" &&
        isOptionalNullableString(node["label"]) &&
        (node["referenceType"] === "collapsed" ||
          node["referenceType"] === "full" ||
          node["referenceType"] === "shortcut")
      );
    default:
      return false;
  }
}

const formattedContentSchema = z.custom<SerializedMessage["formatted"]>(
  (value) => {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      return false;
    }
    const root = value as Record<string, unknown>;
    return (
      root["type"] === "root" &&
      hasValidMdastBase(root, ["children"]) &&
      hasMdastChildren(root)
    );
  },
  "must be a valid formatted-content root",
);

const serializedMessageSchema = z
  .object({
    _type: z.literal("chat:Message"),
    attachments: z.array(
      z
        .object({
          type: z.enum(["image", "file", "video", "audio"]),
          url: z.string().optional(),
          name: z.string().optional(),
          mimeType: z.string().optional(),
          size: z.number().finite().optional(),
          width: z.number().finite().optional(),
          height: z.number().finite().optional(),
          fetchMetadata: z.record(z.string(), z.string()).optional(),
        })
        .strict(),
    ),
    author: z
      .object({
        userId: z.string(),
        userName: z.string(),
        fullName: z.string(),
        isBot: z.union([z.boolean(), z.literal("unknown")]),
        isMe: z.boolean(),
      })
      .strict(),
    formatted: formattedContentSchema,
    id: z.string().min(1),
    isMention: z.boolean().optional(),
    links: z
      .array(
        z
          .object({
            url: z.string(),
            title: z.string().optional(),
            description: z.string().optional(),
            imageUrl: z.string().optional(),
            siteName: z.string().optional(),
          })
          .strict(),
      )
      .optional(),
    metadata: z
      .object({
        dateSent: serializedDateSchema,
        edited: z.boolean(),
        editedAt: serializedDateSchema.optional(),
      })
      .strict(),
    raw: z.unknown(),
    text: z.string(),
    threadId: z.string().min(1),
  })
  .strict() satisfies z.ZodType<SerializedMessage>;

export const serializedSlackThreadSchema = z
  .object({
    _type: z.literal("chat:Thread"),
    adapterName: z.literal("slack"),
    channelId: z.string().min(1),
    channelVisibility: z
      .enum(["private", "workspace", "external", "unknown"])
      .optional(),
    currentMessage: serializedMessageSchema.optional(),
    id: z.string().min(1),
    isDM: z.boolean(),
  })
  .strict() satisfies z.ZodType<SerializedSlackThread>;

const slackInstallationSchema = z
  .object({
    enterpriseId: z.string().optional(),
    isEnterpriseInstall: z.boolean().optional(),
    teamId: z.string().optional(),
  })
  .strict() satisfies z.ZodType<SlackInstallationContext>;

const slackConversationMessageMetadataBaseSchema = z.object({
  // Ingress found the author on the allowed domains.
  authorTrusted: z.literal(true).optional(),
  installation: slackInstallationSchema.optional(),
  message: serializedMessageSchema,
  platform: z.literal("slack"),
  route: slackConversationRouteSchema,
  // The message's `action_token`, sealed for it (`chat/slack/action-token.ts`).
  // `message` and `thread` never hold the token itself.
  sealedActionToken: z
    .string()
    .refine(isEncryptedSecret, "must be an encryption envelope")
    .optional(),
  thread: serializedSlackThreadSchema,
});

const slackConversationMessageMetadataSchema = z.union([
  slackConversationMessageMetadataBaseSchema.strict(),
  slackConversationMessageMetadataBaseSchema
    .extend({
      kind: z.literal("event"),
      event: z
        .object({
          eventKey: z.string(),
          eventType: z.string(),
          namespace: z.string(),
          identifier: z.string(),
          subscriptionId: z.string(),
          trustedSummary: z.string().optional(),
          objectType: objectTypeSchema.optional(),
        })
        .strict(),
    })
    .strict(),
]);

export type SlackConversationMessageMetadata = z.output<
  typeof slackConversationMessageMetadataSchema
>;

/** Parse the serialized Slack message/thread envelope stored in the mailbox. */
export function parseSlackMetadata(
  value: AgentInput["metadata"],
): SlackConversationMessageMetadata | undefined {
  const parsed = slackConversationMessageMetadataSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}
