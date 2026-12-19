import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import {
  ACP_AUTHORIZATION_TTL_MS,
  acpCallbackUrl,
  acpChallenge,
  acpExchangeSchema,
  type AcpExchange,
  type AcpLoopback,
} from "../../api/acp/loopback";

export const desktopNotification = {
  jsonrpc: "2.0",
  method: "_junior/acp/desktop",
} as const;

export function desktopAvailable(
  env: NodeJS.ProcessEnv,
  platform = process.platform,
): boolean {
  if (
    env["SSH_CONNECTION"] ||
    env["SSH_TTY"] ||
    env["SSH_CLIENT"] ||
    env["NO_BROWSER"]
  )
    return false;
  return (
    platform === "darwin" ||
    platform === "win32" ||
    Boolean(env["DISPLAY"] || env["WAYLAND_DISPLAY"])
  );
}

export async function listenForAcpSignIn(
  exchange: (proof: AcpExchange) => Promise<void>,
): Promise<{ params: AcpLoopback; close: () => void }> {
  const verifier = randomBytes(32).toString("base64url");
  const state = randomBytes(32).toString("base64url");
  const server = createServer((req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.setHeader("Connection", "close");
    const url = URL.parse(req.url ?? "", callback);
    if (
      req.method !== "GET" ||
      req.headers.host !== callback.host ||
      url?.origin !== callback.origin ||
      url.pathname !== callback.pathname ||
      url.searchParams.get("state") !== state
    ) {
      res.writeHead(400).end("Invalid sign-in request.");
      return;
    }
    const proof = acpExchangeSchema.safeParse({
      code: url.searchParams.get("code"),
      transactionId: url.searchParams.get("transactionId"),
      verifier,
    });
    if (!proof.success) {
      res.writeHead(400).end("Invalid sign-in request.");
      return;
    }
    void exchange(proof.data).then(
      () =>
        res
          .writeHead(200)
          .end(
            "Connected. You can close this window and return to your ACP client.",
          ),
      () =>
        res
          .writeHead(403)
          .end("Sign-in failed. Return to your ACP client and try again."),
    );
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address();
  if (!addr || typeof addr === "string") {
    server.close();
    throw new Error("Could not open the local sign-in port.");
  }
  const callback = acpCallbackUrl(addr.port);
  const close = () => {
    clearTimeout(timer);
    server.close();
  };
  const timer = setTimeout(close, ACP_AUTHORIZATION_TTL_MS).unref();
  return {
    params: { port: addr.port, state, challenge: acpChallenge(verifier) },
    close,
  };
}
