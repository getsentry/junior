import type { MiddlewareHandler } from "hono";

export interface WebSocketPeer {
  close(code?: number, reason?: string): void;
  send(data: unknown): void;
}

export interface WebSocketHooks {
  close?(peer: WebSocketPeer): void;
  message?(
    peer: WebSocketPeer,
    message: { rawData: string | ArrayBuffer | Uint8Array },
  ): void;
  open?(peer: WebSocketPeer): void;
  upgrade?(
    request: Request,
  ): void | { headers: HeadersInit } | Promise<void | { headers: HeadersInit }>;
}

type HookedResponse = Response & { crossws?: WebSocketHooks };

export function isWebSocketUpgrade(request: Request): boolean {
  return request.headers.get("upgrade")?.toLowerCase() === "websocket";
}

export function upgradeWebSocket(hooks: WebSocketHooks): Response {
  const response: HookedResponse = new Response(null, { status: 426 });
  response.crossws = hooks;
  return response;
}

export const refuseUnhookedUpgrades: MiddlewareHandler = async (c, next) => {
  await next();
  if (!isWebSocketUpgrade(c.req.raw)) return;
  const response: HookedResponse = c.res;
  response.crossws ??= {
    upgrade() {
      throw response;
    },
  };
};
