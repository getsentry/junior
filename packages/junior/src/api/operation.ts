/**
 * Own API operations: one definition serves a REST route and an MCP tool.
 *
 * Define work that both surfaces offer as an operation. When MCP clients
 * need a slimmer result, the operation declares `mcp` to map the REST result
 * to it. Hand-write an MCP tool only when no REST route does the same work.
 */
import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import type { Context } from "hono";
import type * as z from "zod";
import type { User } from "@sentry/junior-plugin-api";
import type { AppContext } from "@/app/context-types";
import type { ConversationWorkQueue } from "@/chat/task-execution/queue";
import { invalidRequestMessage, jsonResponse, throwApiError } from "./http";
import type { McpScope } from "./mcp/oauth/scopes";
import type { AuthenticatedApiEnv } from "./route";

/** Services that both surfaces give an operation. */
export interface ApiOperationServices {
  app: AppContext;
  queue: ConversationWorkQueue;
}

/** A result that both surfaces return: a JSON object. */
type ApiOperationOutput = z.ZodType<
  Record<string, unknown>,
  Record<string, unknown>
>;

/**
 * The result that MCP clients get instead of the REST result, such as a
 * slimmer view of each row. `toOutput` maps the REST result to it.
 */
export interface ApiOperationMcpOutput<
  TOutput extends ApiOperationOutput,
  TMcpOutput extends z.ZodObject,
> {
  output: TMcpOutput;
  toOutput(
    result: z.input<TOutput>,
    services: ApiOperationServices,
  ): z.input<TMcpOutput>;
}

/**
 * One operation that a viewer can run. `input` holds the route params, the
 * query, and the request body as one object. Its field descriptions are the
 * MCP tool docs. `output` is an object, or a union of objects that MCP lists
 * with no output schema. `run` reports a client error with `throwApiError`.
 */
export interface ApiOperation<
  TInput extends z.ZodObject = z.ZodObject,
  TOutput extends ApiOperationOutput = ApiOperationOutput,
  TMcpOutput extends z.ZodObject = z.ZodObject,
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
  run: (
    viewer: User,
    input: z.output<TInput>,
    services: ApiOperationServices,
  ) => Promise<z.input<TOutput>>;
  /** Set when MCP clients get a different result than REST. */
  mcp?: ApiOperationMcpOutput<TOutput, TMcpOutput>;
}

/** Define an operation and keep its input and output types. */
export function defineApiOperation<
  TInput extends z.ZodObject,
  TOutput extends ApiOperationOutput,
  TMcpOutput extends z.ZodObject = z.ZodObject,
>(
  operation: ApiOperation<TInput, TOutput, TMcpOutput>,
): ApiOperation<TInput, TOutput, TMcpOutput> {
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
>(operation: ApiOperation<TInput, TOutput>, services: ApiOperationServices) {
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
