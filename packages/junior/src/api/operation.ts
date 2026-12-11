/**
 * Own operations: one definition serves the REST API, an MCP tool, and an
 * agent tool. The core fields define the work. Each distribution can
 * override the input and output, such as a slimmer MCP result or snake_case
 * agent keys, and adds the fields that only it needs. Hand-write a tool only
 * when no operation does the same work.
 */
import {
  deprecatedOperationPath,
  serializeWithDeprecatedConversationKeys,
  withThreadInputKeys,
} from "@/api/deprecated-conversation-keys";
import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import type { Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type * as z from "zod";
import type { User } from "@sentry/junior-plugin-api";
import type { AppContext } from "@/app/context-types";
import type { AttachmentStorage } from "@/chat/attachments/storage";
import type { AnyToolDefinition } from "@/chat/tool-support/definition";
import type { ToolRuntimeContext } from "@/chat/tool-support/types";
import type { ThreadWorkQueue } from "@/chat/task-execution/queue";
import {
  emptyResponse,
  invalidRequestMessage,
  jsonResponse,
  throwApiError,
} from "./http";
import type { McpScope } from "./mcp/oauth/scopes";
import type { AuthenticatedApiEnv, JuniorApiEnv } from "./route";
import { requireViewer, type Viewer } from "./viewer";

/** Services that every distribution gives an operation. */
export interface OperationServices {
  app: AppContext;
  attachmentStorage: AttachmentStorage;
  queue: ThreadWorkQueue;
}

/** The hints that an operation gives MCP clients about its effects. */
export type OperationAnnotations = Required<
  Pick<ToolAnnotations, "destructiveHint" | "idempotentHint" | "readOnlyHint">
>;

/** The hints of an operation that only reads. */
export const readAnnotations: OperationAnnotations = {
  destructiveHint: false,
  idempotentHint: true,
  readOnlyHint: true,
};

/** The hints of an operation that writes and is safe to repeat. */
export const writeAnnotations: OperationAnnotations = {
  destructiveHint: false,
  idempotentHint: true,
  readOnlyHint: false,
};

/** A result that every distribution returns: a JSON object. */
export type OperationOutput = z.ZodType<
  Record<string, unknown>,
  Record<string, unknown>
>;

/**
 * The input and output that one distribution uses instead of the core ones.
 * `toInput` maps its input to the core input, and `toOutput` maps the core
 * result to its output. Both get the viewer that runs the operation.
 */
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

/** How REST serves an operation as a route. */
export interface ApiOverrides {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  /**
   * The full route path, such as `/api/automations/:id`. Each `:name`
   * segment fills the input field of that name. A GET route reads the other
   * fields from the query, and other methods read them from the JSON body.
   */
  path: `/api/${string}`;
  /** `201` answers a created resource, and `204` answers with no body. */
  status?: 201 | 204;
  /** The largest request body in bytes, for a route that takes large text. */
  bodyLimit?: number;
  /** Headers of a JSON response, such as a private cache policy. */
  headers?: Record<string, string>;
}

/** How MCP serves an operation as a tool. */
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
  /** The OAuth scope that unlocks the tool. */
  scope: McpScope;
}

/** How the agent runs an operation as a tool in a Turn. */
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
  /** Replaces the core description in the tool list. */
  description?: string;
  /** How a Turn lists the tool. `deferred` tools are found with searchTools. */
  exposure: AnyToolDefinition["exposure"];
  /** The searchTools group of a deferred tool, such as `automations`. */
  source?: AnyToolDefinition["source"];
  /** The viewer that the Turn acts as. Throws a repairable error when none. */
  viewer(context: ToolRuntimeContext): Promise<TViewer>;
  /** `review` sends each call to Guardian before it runs. */
  approvalMode?: AnyToolDefinition["approvalMode"];
  /** `sequential` runs the call alone in its step. */
  executionMode?: AnyToolDefinition["executionMode"];
  /** Describe one call for Guardian from stored records. */
  guardian?(
    input: z.output<TOverrideInput>,
    context: ToolRuntimeContext,
  ): ReturnType<NonNullable<AnyToolDefinition["guardian"]>>;
}

/**
 * One unit of work that a viewer can run. `input` holds the route params,
 * the query, and the request body as one object. `output` is an object, or a
 * union of objects that MCP lists with no output schema. `run` reports a
 * client error with `throwApiError`. REST and MCP pass a User as `TViewer`.
 */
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
  /** Set when REST serves the operation. */
  api?: ApiOverrides;
  /** Set when MCP serves the operation. */
  mcp?: McpOverrides<TInput, TOutput, TMcpInput, TMcpOutput>;
  /** Set when the agent runs the operation. */
  agent?: AgentOverrides<TInput, TOutput, TViewer, TAgentInput, TAgentOutput>;
}

/**
 * An operation as REST and MCP see it. They run it as the signed-in User and
 * ignore its agent overrides.
 */
export type SignedInOperation<
  TInput extends z.ZodObject = z.ZodObject,
  TOutput extends OperationOutput = OperationOutput,
> = Omit<Operation<TInput, TOutput>, "agent">;

/** Define an operation and keep its input, output, and override types. */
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

// Route params win over body fields, and body fields win over query fields.
function apiOperationHandler<
  TInput extends z.ZodObject,
  TOutput extends OperationOutput,
>(
  operation: SignedInOperation<TInput, TOutput>,
  services: OperationServices,
  deprecatedPath: boolean,
) {
  return async (context: Context<AuthenticatedApiEnv>): Promise<Response> => {
    const body = await readJsonBody(context);
    // A body that is not an object fails the input schema as it is.
    const input = operation.input.safeParse(
      typeof body === "object" && body !== null && !Array.isArray(body)
        ? withThreadInputKeys(operation.input, {
            ...context.req.query(),
            ...body,
            ...context.req.param(),
          })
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
    return jsonResponse(
      operation.output,
      result,
      { headers: operation.api?.headers, status: status ?? 200 },
      deprecatedPath
        ? serializeWithDeprecatedConversationKeys(operation.output)
        : undefined,
    );
  };
}

/**
 * Serve an operation at its `api` route for the signed-in viewer. Each
 * operation names its full path, so the API serves every operation from
 * the one registry.
 */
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
  const deprecatedPath = deprecatedOperationPath(route.path);
  const routes = [
    {
      path: route.path,
      handler: apiOperationHandler(operation, services, false),
    },
    ...(deprecatedPath
      ? [
          {
            path: deprecatedPath,
            handler: apiOperationHandler(operation, services, true),
          },
        ]
      : []),
  ];
  for (const { path, handler } of routes) {
    if (route.bodyLimit) {
      router.on(
        route.method,
        path,
        requireViewer,
        bodyLimit({ maxSize: route.bodyLimit }),
        handler,
      );
    } else {
      router.on(route.method, path, requireViewer, handler);
    }
  }
}
