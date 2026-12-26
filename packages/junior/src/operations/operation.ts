import type { EngineAppContext } from "@/chat/core-hooks/engine-app-context";
import type { ToolAnnotations } from "@modelcontextprotocol/server";
import type * as z from "zod";
import type { User } from "@sentry/junior-plugin-api";
import type { AttachmentStorage } from "@/chat/attachments/storage";
import type { AnyToolDefinition } from "@/chat/tool-support/definition";
import type { ToolRuntimeContext } from "@/chat/tool-runtime/types";
import type { WaitUntilFn } from "@/wait-until";
import type { McpScope } from "./mcp-scopes";
import type { Viewer } from "./viewer";

export interface OperationServices<TApp = EngineAppContext> {
  app: TApp;
  attachmentStorage: AttachmentStorage;
  waitUntil: WaitUntilFn;
}

export type OperationAnnotations = Required<
  Pick<ToolAnnotations, "destructiveHint" | "idempotentHint" | "readOnlyHint">
>;

export const readAnnotations: OperationAnnotations = {
  destructiveHint: false,
  idempotentHint: true,
  readOnlyHint: true,
};

export const writeAnnotations: OperationAnnotations = {
  destructiveHint: false,
  idempotentHint: true,
  readOnlyHint: false,
};

export type OperationOutput = z.ZodType<
  Record<string, unknown>,
  Record<string, unknown>
>;

export interface OperationOverrides<
  TInput extends z.ZodObject,
  TOutput extends OperationOutput,
  TContext,
  TViewer extends Viewer,
  TOverrideInput extends z.ZodObject,
  TOverrideOutput extends z.ZodObject,
> {
  input?: {
    schema: TOverrideInput;
    toInput(
      input: z.output<TOverrideInput>,
      context: TContext,
      viewer: TViewer,
    ): z.input<TInput> | Promise<z.input<TInput>>;
  };
  output?: {
    schema: TOverrideOutput;
    toOutput(
      result: z.input<TOutput>,
      context: TContext,
      viewer: TViewer,
    ): z.input<TOverrideOutput> | Promise<z.input<TOverrideOutput>>;
  };
}

export interface ApiOverrides {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: `/api/${string}`;
  status?: 201 | 204;
  bodyLimit?: number;
  headers?: Record<string, string>;
  jsonBody?: true;
}

export interface McpOverrides<
  TInput extends z.ZodObject,
  TOutput extends OperationOutput,
  TOverrideInput extends z.ZodObject,
  TOverrideOutput extends z.ZodObject,
> extends OperationOverrides<
  TInput,
  TOutput,
  OperationServices,
  User,
  TOverrideInput,
  TOverrideOutput
> {
  title: string;
  scope: McpScope;
}

export interface AgentOverrides<
  TInput extends z.ZodObject,
  TOutput extends OperationOutput,
  TViewer extends Viewer,
  TOverrideInput extends z.ZodObject,
  TOverrideOutput extends z.ZodObject,
> extends OperationOverrides<
  TInput,
  TOutput,
  ToolRuntimeContext,
  TViewer,
  TOverrideInput,
  TOverrideOutput
> {
  description?: string;
  exposure: AnyToolDefinition["exposure"];
  source?: AnyToolDefinition["source"];
  viewer(context: ToolRuntimeContext): Promise<TViewer>;
  approvalMode?: AnyToolDefinition["approvalMode"];
  guardian?(
    input: z.output<TOverrideInput>,
    context: ToolRuntimeContext,
  ): ReturnType<NonNullable<AnyToolDefinition["guardian"]>>;
}

export interface Operation<
  TInput extends z.ZodObject = z.ZodObject,
  TOutput extends OperationOutput = OperationOutput,
  TViewer extends Viewer = User,
  TMcpInput extends z.ZodObject = z.ZodObject,
  TMcpOutput extends z.ZodObject = z.ZodObject,
  TAgentInput extends z.ZodObject = z.ZodObject,
  TAgentOutput extends z.ZodObject = z.ZodObject,
> {
  name: string;
  description: string;
  input: TInput;
  output: TOutput;
  annotations: OperationAnnotations;
  run(
    viewer: TViewer,
    input: z.output<TInput>,
    services: OperationServices,
  ): Promise<z.input<TOutput>>;
  api?: ApiOverrides;
  mcp?: McpOverrides<TInput, TOutput, TMcpInput, TMcpOutput>;
  agent?: AgentOverrides<TInput, TOutput, TViewer, TAgentInput, TAgentOutput>;
}

export type SignedInOperation<
  TInput extends z.ZodObject = z.ZodObject,
  TOutput extends OperationOutput = OperationOutput,
> = Omit<Operation<TInput, TOutput>, "agent">;

export function defineOperation<
  TInput extends z.ZodObject,
  TOutput extends OperationOutput,
  TViewer extends Viewer = User,
  TMcpInput extends z.ZodObject = z.ZodObject,
  TMcpOutput extends z.ZodObject = z.ZodObject,
  TAgentInput extends z.ZodObject = z.ZodObject,
  TAgentOutput extends z.ZodObject = z.ZodObject,
>(
  operation: Operation<
    TInput,
    TOutput,
    TViewer,
    TMcpInput,
    TMcpOutput,
    TAgentInput,
    TAgentOutput
  >,
): Operation<
  TInput,
  TOutput,
  TViewer,
  TMcpInput,
  TMcpOutput,
  TAgentInput,
  TAgentOutput
> {
  return operation;
}
