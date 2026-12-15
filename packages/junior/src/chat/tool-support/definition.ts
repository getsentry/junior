import { Kind, type Static, type TSchema } from "@sinclair/typebox";
import type { ToolExecutionMode } from "@earendil-works/pi-agent-core";
import type { ToolAnnotations, ToolExposure } from "@sentry/junior-plugin-api";
import * as z from "zod";
import type { Action } from "@/chat/guardian/guardian";
import type { ThreadPrivacy } from "@/chat/thread-privacy";

export interface JsonSchemaObject {
  [key: string]: unknown;
}
export type ToolInputSchema = TSchema | JsonSchemaObject;

export type { ToolExposure };

export interface ToolApprovalResolution {
  serverHints?: ToolAnnotations;
  skipReview?: true;
  description?: string;
  name?: string;
  source?: {
    description: string;
    id: string;
  };
}

export const toolApprovalModeSchema = z.enum(["auto", "review", "approve"]);

export type ToolApprovalMode = z.output<typeof toolApprovalModeSchema>;

export interface ToolApprovalMetadata {
  approvalMode?: ToolApprovalMode | undefined;
  annotations?: ToolAnnotations;
}

export type ActionDescription = Pick<
  Action,
  "target" | "toolDecision" | "summary"
>;

export interface ToolExecuteOptions {
  experimental_context?: unknown;
  signal?: AbortSignal;
  conversationPrivacy?: ThreadPrivacy;
  toolCallId?: string;
}

interface BaseToolDefinition<
  TInput,
  TInputSchema extends ToolInputSchema,
> extends ToolApprovalMetadata {
  guardian?(
    input: TInput,
  ): ActionDescription | undefined | Promise<ActionDescription | undefined>;
  describeProposal?(input: TInput): string;
  identity?: {
    id: string;
    name: string;
    plugin: string;
  };
  source?: {
    description: string;
    id: string;
  };
  disabledReason?: string;
  description: string;
  exposure?: ToolExposure;
  inputSchema: TInputSchema;
  outputSchema?: ToolInputSchema;
  privateTraceResult?(result: unknown): unknown;
  /** @deprecated */
  promptSnippet?: string;
  /** @deprecated */
  promptGuidelines?: string[];
  prepareArguments?: (args: unknown) => TInput;
  resolveApprovalMetadata?(
    input: TInput,
  ):
    | Promise<ToolApprovalResolution | undefined>
    | ToolApprovalResolution
    | undefined;
  executionMode?: ToolExecutionMode;
  execute?: (
    input: TInput,
    options: ToolExecuteOptions,
  ) => Promise<unknown> | unknown;
}

export interface ToolDefinition<
  TInputSchema extends TSchema = TSchema,
> extends BaseToolDefinition<Static<TInputSchema>, TInputSchema> {}

export interface AnyToolDefinition extends ToolApprovalMetadata {
  guardian?(
    input: unknown,
  ): ActionDescription | undefined | Promise<ActionDescription | undefined>;
  describeProposal?(input: unknown): string;
  identity?: {
    id: string;
    name: string;
    plugin: string;
  };
  source?: {
    description: string;
    id: string;
  };
  disabledReason?: string;
  description: string;
  exposure?: ToolExposure;
  inputSchema: ToolInputSchema;
  outputSchema?: ToolInputSchema | undefined;
  privateTraceResult?(result: unknown): unknown;
  /** @deprecated */
  promptSnippet?: string;
  /** @deprecated */
  promptGuidelines?: string[];
  executionMode?: ToolExecutionMode;
  execute?(
    input: unknown,
    options: ToolExecuteOptions,
  ): Promise<unknown> | unknown;
  prepareArguments?(args: unknown): unknown;
  resolveApprovalMetadata?(
    input: unknown,
  ):
    | Promise<ToolApprovalResolution | undefined>
    | ToolApprovalResolution
    | undefined;
}

export type ToolRegistry = Record<string, AnyToolDefinition>;

export function isTypeBoxInputSchema(
  schema: ToolInputSchema,
): schema is TSchema {
  return typeof schema === "object" && schema !== null && Kind in schema;
}

export function tool<TInputSchema extends TSchema>(
  definition: ToolDefinition<TInputSchema>,
): ToolDefinition<TInputSchema> {
  return definition;
}

export function disabledToolMessage(toolName: string, reason: string): string {
  return `${toolName} is disabled in this Turn. ${reason} Do not call it again in this Turn.`;
}

export function disableTools(
  tools: ToolRegistry,
  reason: string | undefined,
): ToolRegistry {
  if (!reason) return tools;
  return Object.fromEntries(
    Object.entries(tools).map(([name, tool]) => [
      name,
      { ...tool, disabledReason: reason },
    ]),
  );
}
