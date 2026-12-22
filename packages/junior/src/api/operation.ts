import type { ToolAnnotations } from "@modelcontextprotocol/server";
import type { Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type * as z from "zod";
import type { User } from "@sentry/junior-plugin-api";
import type { AppContext } from "@/app/context-types";
import type { AttachmentStorage } from "@/chat/attachments/storage";
import type { AnyToolDefinition } from "@/chat/tool-support/definition";
import type { ToolRuntimeContext } from "@/chat/tool-support/types";
import type { WaitUntilFn } from "@/handlers/types";
import {
  emptyResponse,
  invalidRequestMessage,
  jsonResponse,
  throwApiError,
} from "./http";
import type { McpScope } from "./oauth/scopes";
import type { AuthenticatedApiEnv, JuniorApiEnv } from "./route";
import { requireViewer, type Viewer } from "./viewer";

export interface OperationServices {
  app: AppContext;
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

async function readJsonBody(
  context: Context<AuthenticatedApiEnv>,
): Promise<unknown> {
  const text = await context.req.text();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch (error) {
    throwApiError(400, "Malformed JSON in request body", error);
  }
}

function isJsonRequest(context: Context<AuthenticatedApiEnv>): boolean {
  const mediaType = context.req.header("content-type")?.split(";")[0];
  return mediaType?.trim().toLowerCase() === "application/json";
}

function apiOperationHandler<
  TInput extends z.ZodObject,
  TOutput extends OperationOutput,
>(operation: SignedInOperation<TInput, TOutput>, services: OperationServices) {
  return async (context: Context<AuthenticatedApiEnv>): Promise<Response> => {
    if (operation.api?.jsonBody && !isJsonRequest(context)) {
      throwApiError(415, "Send the request body as application/json.");
    }
    const body = await readJsonBody(context);
    const input = operation.input.safeParse(
      typeof body === "object" && body !== null && !Array.isArray(body)
        ? { ...context.req.query(), ...body, ...context.req.param() }
        : body,
    );
    if (!input.success) {
      throwApiError(
        400,
        invalidRequestMessage(
          context.req.method === "GET"
            ? "Invalid request parameters."
            : "Invalid request body.",
          input.error,
        ),
        input.error,
      );
    }
    const result = await operation.run(
      context.get("viewer"),
      input.data,
      services,
    );
    const status = operation.api?.status;
    if (status === 204) return emptyResponse();
    return jsonResponse(operation.output, result, {
      headers: operation.api?.headers,
      status: status ?? 200,
    });
  };
}

export function serveOperation<
  TInput extends z.ZodObject,
  TOutput extends OperationOutput,
>(
  router: Hono<JuniorApiEnv>,
  operation: SignedInOperation<TInput, TOutput>,
  services: OperationServices,
): void {
  const route = operation.api;
  if (!route) return;
  const handler = apiOperationHandler(operation, services);
  if (route.bodyLimit) {
    router.on(
      route.method,
      route.path,
      requireViewer,
      bodyLimit({ maxSize: route.bodyLimit }),
      handler,
    );
  } else {
    router.on(route.method, route.path, requireViewer, handler);
  }
}
