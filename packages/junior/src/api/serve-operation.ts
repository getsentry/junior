import type { Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type * as z from "zod";
import {
  emptyResponse,
  invalidRequestMessage,
  jsonResponse,
  throwApiError,
} from "@/operations/http";
import type {
  OperationOutput,
  OperationServices,
  SignedInOperation,
} from "@/operations/operation";
import type { AuthenticatedApiEnv, JuniorApiEnv } from "@/operations/route-env";
import { requireViewer } from "@/operations/viewer";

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
