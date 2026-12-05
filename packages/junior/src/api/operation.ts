/**
 * Own API operations: one definition serves a REST route, an MCP tool, and
 * an agent tool. A surface that needs other input or output, such as a
 * slimmer result or snake_case tool keys, declares a projection. Hand-write
 * a tool only when no operation does the same work.
 */
import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import type { Context } from "hono";
import type * as z from "zod";
import type { User } from "@sentry/junior-plugin-api";
import type { AppContext } from "@/app/context-types";
import type { AnyToolDefinition } from "@/chat/tool-support/definition";
import type { ToolRuntimeContext } from "@/chat/tool-support/types";
import type { ConversationWorkQueue } from "@/chat/task-execution/queue";
import { invalidRequestMessage, jsonResponse, throwApiError } from "./http";
import type { McpScope } from "./mcp/oauth/scopes";
import type { AuthenticatedApiEnv } from "./route";

/** Services that every surface gives an operation. */
export interface ApiOperationServices {
  app: AppContext;
  queue: ConversationWorkQueue;
}

/** A result that every surface returns: a JSON object. */
export type ApiOperationOutput = z.ZodType<
  Record<string, unknown>,
  Record<string, unknown>
>;

/**
 * What one surface takes and returns instead of `input` and `output`.
 * `toInput` maps the surface input to `input`, and `toOutput` maps the
 * result to the surface output.
 */
export interface ApiOperationProjection<
  TInput extends z.ZodObject,
  TOutput extends ApiOperationOutput,
  TContext,
  TSurfaceInput extends z.ZodObject,
  TSurfaceOutput extends z.ZodObject,
> {
  input?: {
    schema: TSurfaceInput;
    toInput(
      input: z.output<TSurfaceInput>,
      context: TContext,
    ): z.input<TInput> | Promise<z.input<TInput>>;
  };
  output?: {
    schema: TSurfaceOutput;
    toOutput(
      result: z.input<TOutput>,
      context: TContext,
    ): z.input<TSurfaceOutput>;
  };
}

/**
 * How the agent runs an operation as a tool: the tool's source and
 * exposure, and the viewer that a Turn acts as.
 */
export interface ApiOperationAgentProjection<
  TInput extends z.ZodObject,
  TOutput extends ApiOperationOutput,
  TViewer,
  TSurfaceInput extends z.ZodObject,
  TSurfaceOutput extends z.ZodObject,
> extends ApiOperationProjection<
  TInput,
  TOutput,
  ToolRuntimeContext,
  TSurfaceInput,
  TSurfaceOutput
> {
  description?: string;
  exposure: AnyToolDefinition["exposure"];
  source: NonNullable<AnyToolDefinition["source"]>;
  /** The viewer that the Turn acts as. Throws a repairable error when none. */
  viewer(context: ToolRuntimeContext): Promise<TViewer>;
}

/**
 * One operation that a viewer can run. `input` holds the route params, the
 * query, and the request body as one object. `output` is an object, or a
 * union of objects that MCP lists with no output schema. `run` reports a
 * client error with `throwApiError`. `TViewer` must take a User.
 */
export interface ApiOperation<
  TInput extends z.ZodObject = z.ZodObject,
  TOutput extends ApiOperationOutput = ApiOperationOutput,
  TViewer = User,
  TMcpInput extends z.ZodObject = z.ZodObject,
  TMcpOutput extends z.ZodObject = z.ZodObject,
  TAgentInput extends z.ZodObject = z.ZodObject,
  TAgentOutput extends z.ZodObject = z.ZodObject,
> {
  name: string;
  title: string;
  description: string;
  /** The MCP scope that unlocks the tool. */
  scope: McpScope;
  input: TInput;
  output: TOutput;
  annotations: Required<
    Pick<ToolAnnotations, "destructiveHint" | "idempotentHint" | "readOnlyHint">
  >;
  run(
    viewer: TViewer,
    input: z.output<TInput>,
    services: ApiOperationServices,
  ): Promise<z.input<TOutput>>;
  mcp?: ApiOperationProjection<
    TInput,
    TOutput,
    ApiOperationServices,
    TMcpInput,
    TMcpOutput
  >;
  /** Set when the agent runs the operation as a tool. */
  agent?: ApiOperationAgentProjection<
    TInput,
    TOutput,
    TViewer,
    TAgentInput,
    TAgentOutput
  >;
}

/**
 * An operation as REST and MCP see it. They run it as the signed-in User and
 * ignore its agent projection.
 */
export type SignedInApiOperation<
  TInput extends z.ZodObject = z.ZodObject,
  TOutput extends ApiOperationOutput = ApiOperationOutput,
> = Omit<ApiOperation<TInput, TOutput>, "agent">;

/** Define an operation and keep its input, output, and projection types. */
export function defineApiOperation<
  TInput extends z.ZodObject,
  TOutput extends ApiOperationOutput,
  TViewer = User,
  TMcpInput extends z.ZodObject = z.ZodObject,
  TMcpOutput extends z.ZodObject = z.ZodObject,
  TAgentInput extends z.ZodObject = z.ZodObject,
  TAgentOutput extends z.ZodObject = z.ZodObject,
>(
  operation: ApiOperation<
    TInput,
    TOutput,
    TViewer,
    TMcpInput,
    TMcpOutput,
    TAgentInput,
    TAgentOutput
  >,
): ApiOperation<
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
    throwApiError(400, "Invalid request body.", error);
  }
}

/**
 * Serve an operation as a REST handler after `requireViewer`. Route params
 * win over body fields, and body fields win over query fields.
 */
export function apiOperationHandler<
  TInput extends z.ZodObject,
  TOutput extends ApiOperationOutput,
>(
  operation: SignedInApiOperation<TInput, TOutput>,
  services: ApiOperationServices,
) {
  return async (context: Context<AuthenticatedApiEnv>): Promise<Response> => {
    const body = await readJsonBody(context);
    // A body that is not an object fails the input schema as it is.
    const input = operation.input.safeParse(
      typeof body === "object" && body !== null && !Array.isArray(body)
        ? { ...context.req.query(), ...body, ...context.req.param() }
        : body,
    );
    if (!input.success) {
      throwApiError(
        400,
        invalidRequestMessage("Invalid request body.", input.error),
        input.error,
      );
    }
    return jsonResponse(
      operation.output,
      await operation.run(context.get("viewer"), input.data, services),
    );
  };
}
