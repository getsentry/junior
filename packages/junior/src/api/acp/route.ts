import { createHash } from "node:crypto";
import type { User } from "@sentry/junior-plugin-api";
import * as acp from "@agentclientprotocol/sdk";
import * as z from "zod";
import { ACP_THREAD_PREFIX } from "../../threads/acp-thread-id";
import type { AcpErrorContext, ReportAcpError } from "./errors";
import type { AcpThreads } from "./threads";
import {
  acpAuthMethod,
  ACP_AUTH_METHOD_ID,
  beginAcpAuthorization,
  completeAcpAuthorization,
  cancelPendingAcpAuthorization,
  handleAcpAuthorizationResponse,
} from "./auth";
import {
  acceptAcpRequest,
  openAcpSse,
  type AcpPromptStreamOutput,
  type AcpRequestReceipt,
  type AcpStreamRoute,
} from "./transport";
import {
  ACP_MODEL_ID,
  SESSION_HEADER_METHODS,
  acpConnectionIdSchema,
  acpInboundMessageSchema,
  acpSessionIdSchema,
  authenticateParamsSchema,
  cancelParamsSchema,
  initializeClientName,
  initializeParamsSchema,
  listSessionsParamsSchema,
  loadSessionParamsSchema,
  newSessionParamsSchema,
  promptParamsSchema,
  resumeSessionParamsSchema,
  setConfigOptionParamsSchema,
  setTitleParamsSchema,
  supportsUrlElicitation,
  type AcpCall,
  type AcpResponse,
  type CancelParams,
  type PromptParams,
} from "./schema";
import {
  ACP_LOOPBACK_METHOD,
  ACP_LOOPBACK_META,
  acpExchangeSchema,
  acpLoopbackSchema,
} from "./loopback";
import {
  ACP_REFRESH_METHOD,
  ACP_REFRESH_META,
  credentialHashSchema,
} from "./connection";
import {
  createAcpConnection,
  readAcpConnection,
  deleteAcpConnection,
  hasAcpConnectionCredential,
  recordAcpPrompt,
  refreshAcpConnection,
  type AcpConnection,
} from "./connection-state";
import { signInElicitationAnswer } from "./sign-in-elicitations";
import type { AcpState } from "./state";
import { logWarn } from "@/chat/logging";

const ACP_CONNECTION_ID_HEADER = "Acp-Connection-Id";
const ACP_SESSION_ID_HEADER = "Acp-Session-Id";
const OPEN_SESSION_PARAMS = new Map<string, z.ZodType<{ sessionId: string }>>([
  [acp.methods.agent.session.load, loadSessionParamsSchema],
  [acp.methods.agent.session.resume, resumeSessionParamsSchema],
  [acp.methods.agent.session.setConfigOption, setConfigOptionParamsSchema],
]);
const ACP_EVENT_STREAM_MIME_TYPE = "text/event-stream";
const ACP_JSON_MIME_TYPE = "application/json";
const MAX_PROMPT_TEXT_LENGTH = 32_000;

type AcpHttpHandlerOptions = {
  browserAuth?: {
    agentName: string;
    baseURL?: string | undefined;
    findUser: (email: string) => Promise<User | undefined>;
  };
  conversations: AcpThreads;
  onError?: ReportAcpError;
  state: AcpState;
  version: string;
};

function parseParams<T>(schema: z.ZodType<T>, params: unknown): T {
  const parsed = schema.safeParse(params);
  if (parsed.success) return parsed.data;
  const firstPath = parsed.error.issues[0]?.path[0];
  throw acp.RequestError.invalidParams({
    field:
      typeof firstPath === "string" || typeof firstPath === "number"
        ? String(firstPath)
        : "params",
  });
}

function sessionConfigOptions(agentName: string | undefined) {
  if (!agentName) return {};
  return {
    configOptions: [
      {
        category: "model",
        currentValue: ACP_MODEL_ID,
        id: "model",
        name: "Model",
        options: [{ name: agentName, value: ACP_MODEL_ID }],
        type: "select",
      },
    ] satisfies acp.SessionConfigOption[],
  };
}

function resourceLinkText(
  block: Extract<PromptParams["prompt"][number], { type: "resource_link" }>,
): string {
  return [
    "Resource link:",
    `Name: ${block.name}`,
    `URI: ${block.uri}`,
    ...(block.title ? [`Title: ${block.title}`] : []),
    ...(block.description ? [`Description: ${block.description}`] : []),
    ...(block.mimeType ? [`MIME type: ${block.mimeType}`] : []),
    ...(block.size !== undefined && block.size !== null
      ? [`Size: ${block.size} bytes`]
      : []),
  ].join("\n");
}

function promptText(prompt: PromptParams["prompt"]): string {
  if (prompt.length === 0) {
    throw acp.RequestError.invalidParams(
      { field: "prompt" },
      "Prompt must have one or more text or resource link blocks",
    );
  }
  const blocks: string[] = [];
  for (const block of prompt) {
    if (block.type === "resource_link") {
      blocks.push(resourceLinkText(block));
      continue;
    }
    if (!block.text.trim()) {
      throw acp.RequestError.invalidParams(
        { field: "prompt" },
        "Text blocks must not be empty",
      );
    }
    blocks.push(block.text);
  }
  const text = blocks.join("\n");
  if (text.length > MAX_PROMPT_TEXT_LENGTH) {
    throw acp.RequestError.invalidParams(
      { field: "prompt" },
      `Prompt must have at most ${MAX_PROMPT_TEXT_LENGTH} characters`,
    );
  }
  return text;
}

function stableHex(value: string, length = 32): string {
  return createHash("sha256").update(value).digest("hex").slice(0, length);
}

function canonicalJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalJson);
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return value;
  }
  return Object.fromEntries(
    Object.entries(value)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([key, child]) => [key, canonicalJson(child)]),
  );
}

function paramsWithoutMcpServers(params: unknown): unknown {
  if (
    typeof params !== "object" ||
    params === null ||
    !("mcpServers" in params)
  ) {
    return params ?? null;
  }
  return { ...params, mcpServers: [] };
}

function requestKey(call: AcpCall & { id: acp.JsonRpcId }): string {
  const id =
    call.id === null
      ? "null"
      : `${typeof call.id}:${stableHex(String(call.id))}`;
  const payload = JSON.stringify(
    canonicalJson({
      method: call.method,
      params: paramsWithoutMcpServers(call.params),
    }),
  );
  return `${id}:${stableHex(payload)}`;
}

const sessionRouteSchema = z.object({ sessionId: acpSessionIdSchema });

function sessionIdFromCall(call: AcpCall | undefined): string | undefined {
  if (!call || !SESSION_HEADER_METHODS.has(call.method)) return undefined;
  const parsed = sessionRouteSchema.safeParse(call.params);
  return parsed.success ? parsed.data.sessionId : undefined;
}

function determineRoute(
  connectionId: string,
  call: AcpCall,
  headerSessionId: string | undefined,
): AcpStreamRoute | Response {
  const paramsSessionId = sessionIdFromCall(call);
  if (SESSION_HEADER_METHODS.has(call.method) && !headerSessionId) {
    return textResponse("Missing Acp-Session-Id", 400);
  }
  if (
    headerSessionId !== undefined &&
    paramsSessionId !== undefined &&
    headerSessionId !== paramsSessionId
  ) {
    return textResponse("Mismatched Acp-Session-Id", 400);
  }
  return {
    connectionId,
    ...(headerSessionId
      ? { sessionId: headerSessionId }
      : paramsSessionId
        ? { sessionId: paramsSessionId }
        : {}),
  };
}

function resultMessage(
  requestId: acp.JsonRpcId,
  result: unknown,
): acp.AnyResponse {
  return { jsonrpc: "2.0", id: requestId, result };
}

function errorMessage(
  requestId: acp.JsonRpcId,
  error: acp.RequestError,
): acp.AnyResponse {
  return {
    jsonrpc: "2.0",
    id: requestId,
    error: error.toErrorResponse(),
  };
}

function textResponse(body: string, status: number): Response {
  return new Response(body, {
    status,
    headers: { "Content-Type": "text/plain" },
  });
}

function jsonResponse(
  value: acp.AnyResponse,
  status: number,
  headers?: HeadersInit,
): Response {
  const responseHeaders = new Headers(headers);
  if (!responseHeaders.has("Content-Type")) {
    responseHeaders.set("Content-Type", ACP_JSON_MIME_TYPE);
  }
  return new Response(JSON.stringify(value), {
    status,
    headers: responseHeaders,
  });
}

function emptyResponse(status: number): Response {
  return new Response(null, { status });
}

async function createSession(args: {
  call: AcpCall;
  connection: AcpConnection;
  conversations: AcpThreads;
  requestKey: string;
  user: User;
}): Promise<string> {
  parseParams(newSessionParamsSchema, args.call.params);
  const sessionId = `${ACP_THREAD_PREFIX}${stableHex(
    `${args.connection.nonce}:${args.requestKey}`,
  )}`;
  await args.conversations.reserve({
    threadId: sessionId,
    user: args.user,
  });
  return sessionId;
}

async function acceptPrompt(args: {
  call: AcpCall;
  connection: AcpConnection;
  conversations: AcpThreads;
  requestId: acp.JsonRpcId;
  requestKey: string;
  user: User;
}): Promise<{ output: AcpPromptStreamOutput; sessionId: string }> {
  const params = parseParams<PromptParams>(
    promptParamsSchema,
    args.call.params,
  );
  const result = await args.conversations.prompt({
    threadId: params.sessionId,
    idempotencyKey: `${args.connection.nonce}:${args.requestKey}`,
    text: promptText(params.prompt),
    user: args.user,
  });
  if (result.status === "not_found") {
    throw acp.RequestError.resourceNotFound(params.sessionId);
  }
  if (result.status === "active") {
    throw acp.RequestError.invalidParams(
      { field: "sessionId" },
      "This ACP session already has an active prompt",
    );
  }
  return {
    output: {
      afterSeq: result.afterCursor,
      kind: "prompt",
      messageId: result.messageId,
      requestId: args.requestId,
      turnId: result.turnId,
    },
    sessionId: params.sessionId,
  };
}

async function createRequestReceipt(args: {
  agentName: string | undefined;
  call: AcpCall & { id: acp.JsonRpcId };
  connection: AcpConnection;
  conversations: AcpThreads;
  requestKey: string;
  user: User;
}): Promise<AcpRequestReceipt> {
  if (args.call.method === acp.methods.agent.session.new) {
    const sessionId = await createSession(args);
    return {
      outputs: [
        {
          kind: "message",
          message: resultMessage(args.call.id, {
            sessionId,
            ...sessionConfigOptions(args.agentName),
          }),
        },
      ],
    };
  }

  if (args.call.method === acp.methods.agent.session.list) {
    const params = parseParams(
      listSessionsParamsSchema,
      args.call.params ?? {},
    );
    const page = await args.conversations.list({
      cursor: params.cursor ?? undefined,
      user: args.user,
    });
    return {
      outputs: [
        {
          kind: "message",
          message: resultMessage(args.call.id, {
            ...page,
            sessions: page.sessions.map((session) => ({
              ...session,
              cwd: params.cwd ?? "/",
            })),
          } satisfies acp.ListSessionsResponse),
        },
      ],
    };
  }

  if (args.call.method === acp.methods.agent.session.setTitle) {
    const params = parseParams(setTitleParamsSchema, args.call.params);
    const title = await args.conversations.rename({
      threadId: params.sessionId,
      title: params.title,
      user: args.user,
    });
    if (!title) throw acp.RequestError.resourceNotFound(params.sessionId);
    return {
      sessionId: params.sessionId,
      outputs: [
        {
          kind: "message",
          message: resultMessage(args.call.id, {
            title,
          } satisfies acp.SetSessionTitleResponse),
        },
      ],
    };
  }

  const openSessionParams = OPEN_SESSION_PARAMS.get(args.call.method);
  if (openSessionParams) {
    const params = parseParams(openSessionParams, args.call.params);
    if (
      !(await args.conversations.hasAccess({
        threadId: params.sessionId,
        user: args.user,
      }))
    ) {
      throw acp.RequestError.resourceNotFound(params.sessionId);
    }
    return {
      sessionId: params.sessionId,
      outputs: [
        ...(args.call.method === acp.methods.agent.session.load
          ? [{ kind: "replay" as const }]
          : []),
        {
          kind: "message",
          message: resultMessage(
            args.call.id,
            sessionConfigOptions(args.agentName),
          ),
        },
      ],
    };
  }

  if (args.call.method === acp.methods.agent.session.prompt) {
    const prompt = await acceptPrompt({
      ...args,
      requestId: args.call.id,
    });
    return {
      outputs: [prompt.output],
      sessionId: prompt.sessionId,
    };
  }

  throw acp.RequestError.methodNotFound(args.call.method);
}

async function handleCancelNotification(args: {
  call: AcpCall;
  conversations: AcpThreads;
  user: User;
}): Promise<void> {
  const params = parseParams<CancelParams>(
    cancelParamsSchema,
    args.call.params,
  );
  const result = await args.conversations.cancel({
    threadId: params.sessionId,
    user: args.user,
  });
  if (result === "not_found") {
    throw acp.RequestError.resourceNotFound(params.sessionId);
  }
}

async function requireConnection(args: {
  connectionId: string;
  request: Request;
  state: AcpState;
}): Promise<AcpConnection | undefined> {
  const value = await readAcpConnection(args.state, args.connectionId);
  if (
    !value ||
    !hasAcpConnectionCredential(args.request, value.credentialHash)
  ) {
    return undefined;
  }
  return value;
}

function isJsonContentType(contentType: string | null): boolean {
  return (
    contentType?.split(";", 1)[0]?.trim().toLowerCase() === ACP_JSON_MIME_TYPE
  );
}

function initializeResult(
  browserAuthAgentName: string | undefined,
  version: string,
): acp.InitializeResponse {
  return {
    protocolVersion: acp.PROTOCOL_VERSION,
    agentCapabilities: {
      loadSession: true,
      promptCapabilities: {
        image: false,
        audio: false,
        embeddedContext: false,
      },
      sessionCapabilities: { list: {}, resume: {}, title: {} },
    },
    authMethods: browserAuthAgentName
      ? [acpAuthMethod(browserAuthAgentName)]
      : [],
    agentInfo: { name: "junior", version },
  };
}

async function handleInitialize(args: {
  browserAuthAgentName: string | undefined;
  call: AcpCall;
  request: Request;
  state: AcpState;
  version: string;
}): Promise<Response> {
  const requestId = args.call.id;
  if (requestId === undefined) {
    return textResponse("Initialize request must include an ID", 400);
  }
  try {
    parseParams(initializeParamsSchema, args.call.params);
    if (!supportsUrlElicitation(args.call.params)) {
      throw acp.RequestError.invalidParams(
        { field: "clientCapabilities.elicitation.url" },
        "Remote authentication requires URL elicitation support",
      );
    }
    const result = initializeResult(args.browserAuthAgentName, args.version);
    const connection = await createAcpConnection(args.state, args.request);
    return jsonResponse(resultMessage(requestId, result), 200, {
      [ACP_CONNECTION_ID_HEADER]: connection.connectionId,
      "Set-Cookie": connection.cookie,
      "Cache-Control": "no-store",
    });
  } catch (error) {
    if (!(error instanceof acp.RequestError)) throw error;
    logWarn("acp.initialize.rejected", {
      "app.acp.client_name": initializeClientName(args.call.params),
      "app.acp.requested_protocol_version": initializeParamsSchema.safeParse(
        args.call.params,
      ).data?.protocolVersion,
      "error.message": error.message,
      "rpc.response.status_code": String(error.code),
    });
    return jsonResponse(errorMessage(requestId, error), 200);
  }
}

async function handleConnectedPost(args: {
  authenticated?: User | undefined;
  call: AcpCall;
  connection: AcpConnection;
  connectionId: string;
  options: AcpHttpHandlerOptions;
  request: Request;
  route: AcpStreamRoute;
  state: AcpState;
}): Promise<Response> {
  const requestId = args.call.id;
  if (requestId === undefined) {
    if (args.call.method === ACP_LOOPBACK_METHOD) {
      const parsed = acpExchangeSchema.safeParse(args.call.params);
      if (!parsed.success || args.route.sessionId) return emptyResponse(400);
      const result = await completeAcpAuthorization({
        connectionId: args.connectionId,
        state: args.state,
        transactionId: parsed.data.transactionId,
        exchange: parsed.data,
      });
      return emptyResponse(
        result === "completed" ? 202 : result === "busy" ? 503 : 403,
      );
    }
    if (
      args.authenticated &&
      args.call.method === acp.methods.agent.session.cancel
    ) {
      try {
        await handleCancelNotification({
          call: args.call,
          conversations: args.options.conversations,
          user: args.authenticated,
        });
      } catch (error) {
        if (!(error instanceof acp.RequestError)) throw error;
      }
    }
    return emptyResponse(202);
  }

  const identifiedCall = { ...args.call, id: requestId };
  const identifiedRequestKey = requestKey(identifiedCall);
  let acceptedPrompt = false;
  const acceptance: Parameters<typeof acceptAcpRequest>[0] = {
    connectionId: args.connectionId,
    requestKey: identifiedRequestKey,
    state: args.state,
    createReceipt: async (): Promise<AcpRequestReceipt> => {
      try {
        if (identifiedCall.method === acp.methods.agent.authenticate) {
          const params = parseParams(
            authenticateParamsSchema,
            identifiedCall.params,
          );
          if (params.methodId !== ACP_AUTH_METHOD_ID) {
            throw acp.RequestError.invalidParams(
              { field: "methodId" },
              "This authentication method was not advertised",
            );
          }
          if (args.authenticated) {
            return {
              outputs: [
                {
                  kind: "message",
                  message: resultMessage(requestId, {}),
                },
              ],
            };
          }
          if (!args.options.browserAuth) {
            throw acp.RequestError.internalError(
              undefined,
              "ACP authentication requires an enabled dashboard",
            );
          }
          const loopback = acpLoopbackSchema
            .optional()
            .safeParse(params._meta?.[ACP_LOOPBACK_META]);
          if (!loopback.success)
            throw acp.RequestError.invalidParams({ field: ACP_LOOPBACK_META });
          const refreshHash = parseParams(
            credentialHashSchema.optional(),
            params._meta?.[ACP_REFRESH_META],
          );
          return await beginAcpAuthorization({
            refreshHash,
            loopback: loopback.data,
            agentName: args.options.browserAuth.agentName,
            baseURL: args.options.browserAuth.baseURL,
            connectionId: args.connectionId,
            credentialHash: args.connection.credentialHash,
            request: args.request,
            requestId,
            requestKey: identifiedRequestKey,
            state: args.state,
          });
        }
        if (!args.authenticated) {
          throw acp.RequestError.authRequired();
        }
        const receipt = await createRequestReceipt({
          agentName: args.options.browserAuth?.agentName,
          call: identifiedCall,
          connection: args.connection,
          conversations: args.options.conversations,
          requestKey: identifiedRequestKey,
          user: args.authenticated,
        });
        acceptedPrompt =
          identifiedCall.method === acp.methods.agent.session.prompt;
        return receipt;
      } catch (error) {
        if (!(error instanceof acp.RequestError)) throw error;
        const receipt: AcpRequestReceipt = {
          outputs: [
            {
              kind: "message",
              message: errorMessage(requestId, error),
            },
          ],
        };
        if (args.route.sessionId) receipt.sessionId = args.route.sessionId;
        return receipt;
      }
    },
  };
  if (identifiedCall.method === acp.methods.agent.session.prompt) {
    acceptance.reserveRoute = args.route;
  }
  const status = await acceptAcpRequest(acceptance);
  if (status === "busy") {
    return textResponse("ACP request is already being accepted", 503);
  }
  if (status === "expired") {
    return textResponse("Unknown Acp-Connection-Id", 404);
  }
  if (status === "full") {
    return textResponse("ACP stream has too much undelivered output", 503);
  }
  if (acceptedPrompt && args.authenticated) {
    try {
      await recordAcpPrompt(args.state, args.connectionId, args.connection);
    } catch (error) {
      args.options.onError?.(error, "acp.transport.exception", {
        connectionId: args.connectionId,
        userId: args.authenticated.id,
      });
    }
  }
  return emptyResponse(202);
}

async function handleConnectedResponse(args: {
  connectionId: string;
  conversations: AcpThreads;
  response: AcpResponse;
  state: AcpState;
  user: User | undefined;
}): Promise<Response> {
  const signIn = signInElicitationAnswer(args.response);
  if (signIn) {
    if (!signIn.accepted && args.user) {
      const session = { threadId: signIn.sessionId, user: args.user };
      const links = await args.conversations.signInLinks(session);
      if (links.some(signIn.answers)) await args.conversations.cancel(session);
    }
    return emptyResponse(202);
  }
  await handleAcpAuthorizationResponse({
    connectionId: args.connectionId,
    response: args.response,
    state: args.state,
  });
  return emptyResponse(202);
}

export function createAcpHttpHandler(
  options: AcpHttpHandlerOptions,
): (request: Request) => Promise<Response> {
  const state = options.state;

  return async (request) => {
    let authenticated: User | undefined;
    let call: AcpCall | undefined;
    let connectionId: string | undefined;
    let sessionId: string | undefined;
    try {
      if (request.headers.has("Authorization")) {
        return new Response("Unauthorized", { status: 401 });
      }

      const connectionHeader = request.headers.get(ACP_CONNECTION_ID_HEADER);
      if (connectionHeader !== null) {
        const parsed = acpConnectionIdSchema.safeParse(connectionHeader);
        if (!parsed.success) {
          return textResponse("Invalid Acp-Connection-Id", 400);
        }
        connectionId = parsed.data;
      }
      const sessionHeader = request.headers.get(ACP_SESSION_ID_HEADER);
      if (sessionHeader !== null) {
        const parsed = acpSessionIdSchema.safeParse(sessionHeader);
        if (!parsed.success) {
          return textResponse("Invalid Acp-Session-Id", 400);
        }
        sessionId = parsed.data;
      }

      if (request.method === "POST") {
        if (!isJsonContentType(request.headers.get("Content-Type"))) {
          return textResponse("Unsupported Media Type", 415);
        }
        let value: unknown;
        try {
          value = await request.json();
        } catch {
          return textResponse("Invalid JSON", 400);
        }
        if (Array.isArray(value)) {
          return textResponse(
            "Batch JSON-RPC requests are not implemented",
            501,
          );
        }
        const parsedMessage = acpInboundMessageSchema.safeParse(value);
        if (!parsedMessage.success) {
          return textResponse("Invalid JSON-RPC message", 400);
        }
        const message = parsedMessage.data;

        if (message.method === acp.methods.agent.initialize) {
          call = message;
          if (connectionId) {
            return textResponse(
              "Initialize not allowed on existing connection",
              400,
            );
          }
          return await handleInitialize({
            browserAuthAgentName: options.browserAuth?.agentName,
            call,
            request,
            state,
            version: options.version,
          });
        }
        if (!connectionId) {
          return textResponse("Missing Acp-Connection-Id", 400);
        }
        if (message.method === ACP_REFRESH_METHOD) {
          if (message.id !== undefined || sessionId) return emptyResponse(400);
          if (!options.browserAuth) return emptyResponse(401);
          const refreshed = await refreshAcpConnection(
            state,
            connectionId,
            request,
            options.browserAuth.findUser,
          );
          return refreshed.ok
            ? Response.json(
                initializeResult(
                  options.browserAuth.agentName,
                  options.version,
                ),
                { headers: refreshed.headers, status: refreshed.status },
              )
            : refreshed;
        }
        const connection = await requireConnection({
          connectionId,
          request,
          state,
        });
        if (!connection) {
          return textResponse("Unauthorized", 401);
        }
        authenticated = connection.user;
        if (message.method === undefined) {
          return await handleConnectedResponse({
            connectionId,
            conversations: options.conversations,
            response: message,
            state,
            user: authenticated,
          });
        }
        call = message;
        const route = determineRoute(connectionId, call, sessionId);
        if (route instanceof Response) return route;
        return await handleConnectedPost({
          authenticated,
          call,
          connection,
          connectionId,
          options,
          request,
          route,
          state,
        });
      }

      if (!connectionId) {
        return textResponse("Missing Acp-Connection-Id", 400);
      }
      if (request.method === "DELETE") {
        return emptyResponse(
          (await deleteAcpConnection(state, connectionId, request)) ? 202 : 401,
        );
      }
      const connection = await requireConnection({
        connectionId,
        request,
        state,
      });
      if (!connection) {
        return textResponse("Unauthorized", 401);
      }
      authenticated = connection.user;

      if (request.method === "GET") {
        if (request.headers.get("Upgrade")?.toLowerCase() === "websocket") {
          return textResponse("WebSocket upgrade is not implemented", 426);
        }
        const accept = request.headers.get("Accept")?.toLowerCase();
        if (!accept?.includes(ACP_EVENT_STREAM_MIME_TYPE)) {
          return textResponse("Not Acceptable", 406);
        }
        const route: AcpStreamRoute = { connectionId };
        if (sessionId) route.sessionId = sessionId;
        const stream: Parameters<typeof openAcpSse>[0] = {
          conversations: options.conversations,
          credentialHash: connection.credentialHash,
          onError: options.onError,
          requestSignal: request.signal,
          route,
          state,
        };
        if (!sessionId) {
          stream.maintain = async () => {
            await cancelPendingAcpAuthorization({
              reason: "expired",
              connectionId: route.connectionId,
              state,
            });
          };
        }
        if (authenticated) stream.user = authenticated;
        return await openAcpSse(stream);
      }

      return textResponse("Method Not Allowed", 405);
    } catch (error) {
      const threadId = sessionIdFromCall(call) ?? sessionId;
      const context: AcpErrorContext = {};
      if (authenticated) context.userId = authenticated.id;
      if (connectionId) context.connectionId = connectionId;
      if (threadId) context.threadId = threadId;
      options.onError?.(error, "acp.transport.exception", context);
      return textResponse("ACP transport failed", 500);
    }
  };
}
