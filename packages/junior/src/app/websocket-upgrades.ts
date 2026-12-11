/**
 * WebSocket upgrades through Nitro's WebSocket support (crossws). Nitro sends
 * an upgrade request through the app, and takes the connection's hooks from
 * the `crossws` property of the response. A response without hooks would
 * still upgrade, to a socket that does nothing, so every other upgrade gets
 * its plain response instead.
 */
import type { MiddlewareHandler } from "hono";

/** A connected WebSocket peer, as crossws passes it to hooks. */
export interface WebSocketPeer {
  close(code?: number, reason?: string): void;
  send(data: unknown): void;
}

/** The crossws hooks of one WebSocket connection. */
export interface WebSocketHooks {
  close?(peer: WebSocketPeer): void;
  /** `rawData` is a string for a text frame, else binary data. */
  message?(
    peer: WebSocketPeer,
    message: { rawData: string | ArrayBuffer | Uint8Array },
  ): void;
  open?(peer: WebSocketPeer): void;
  /**
   * Return headers to add to the upgrade response, or throw a Response to
   * refuse the upgrade with it.
   */
  upgrade?(
    request: Request,
  ): void | { headers: HeadersInit } | Promise<void | { headers: HeadersInit }>;
}

type HookedResponse = Response & { crossws?: WebSocketHooks };

/** True when the request asks to upgrade to a WebSocket. */
export function isWebSocketUpgrade(request: Request): boolean {
  return request.headers.get("upgrade")?.toLowerCase() === "websocket";
}

/** Answer an upgrade request with the hooks of its connection. */
export function upgradeWebSocket(hooks: WebSocketHooks): Response {
  const response: HookedResponse = new Response(null, { status: 426 });
  response.crossws = hooks;
  return response;
}

/** Refuse each upgrade that no route answered with hooks. */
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
