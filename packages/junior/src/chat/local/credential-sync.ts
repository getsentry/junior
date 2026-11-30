import type { AppContext } from "@/app/context-types";
import { createHmac, createSecretKey, timingSafeEqual } from "node:crypto";
import {
  pluginStoredTokensSchema,
  type PluginStoredTokens,
} from "@sentry/junior-plugin-api";
import * as z from "zod";
import { createUserTokenStore } from "@/chat/capabilities/factory";

const LOCAL_CREDENTIAL_SYNC_CONTEXT = "junior.local-credential-sync.v1";
const LOCAL_CREDENTIAL_SYNC_MAX_AGE_MS = 60_000;

const localCredentialSyncSchema = z
  .object({
    createdAtMs: z.number().finite(),
    provider: z.string().regex(/^[a-z][a-z0-9-]*$/),
    tokens: pluginStoredTokensSchema,
  })
  .strict();

type LocalCredentialSyncPayload = z.infer<typeof localCredentialSyncSchema>;

function syncSecret(app: Pick<AppContext, "config">): string {
  const secret = app.config.secrets.juniorSecret;
  if (!secret) {
    throw new Error("Local credential sync requires JUNIOR_SECRET");
  }
  return secret;
}

/** Sign one local credential payload in its own HMAC domain. */
function signature(app: Pick<AppContext, "config">, body: string): string {
  const signingKey = createSecretKey(Buffer.from(syncSecret(app), "utf8"));
  return createHmac("sha256", signingKey)
    .update(`${LOCAL_CREDENTIAL_SYNC_CONTEXT}:${body}`)
    .digest("base64url");
}

/** Compare credential signatures without leaking a matching prefix by timing. */
function signaturesMatch(expected: string, actual: string): boolean {
  const expectedBuffer = Buffer.from(expected);
  const actualBuffer = Buffer.from(actual);
  return (
    expectedBuffer.length === actualBuffer.length &&
    timingSafeEqual(expectedBuffer, actualBuffer)
  );
}

/** Copy a local user's provider credential to the loopback dev-server broker. */
export async function syncLocalOAuthCredential(
  app: Pick<AppContext, "config">,
  provider: string,
  tokens: PluginStoredTokens,
): Promise<void> {
  const body = JSON.stringify({
    createdAtMs: Date.now(),
    provider,
    tokens,
  } satisfies LocalCredentialSyncPayload);
  const { port } = app.config.development;
  const response = await fetch(
    `http://127.0.0.1:${port}/api/internal/local-oauth-credentials`,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-junior-local-credential-signature": signature(app, body),
      },
      body,
    },
  );
  if (!response.ok) {
    throw new Error(
      `Could not sync local OAuth credential: HTTP ${response.status}`,
    );
  }
}

/** Verify and store one credential sent by the local CLI over loopback. */
export async function receiveLocalOAuthCredential(
  app: Pick<AppContext, "config" | "sql" | "state">,
  request: Request,
): Promise<Response> {
  const hostname = new URL(request.url).hostname;
  if (
    !app.config.development.enabled ||
    (hostname !== "127.0.0.1" && hostname !== "localhost")
  ) {
    return new Response(null, { status: 404 });
  }
  const body = await request.text();
  const actualSignature = request.headers.get(
    "x-junior-local-credential-signature",
  );
  if (
    !actualSignature ||
    !signaturesMatch(signature(app, body), actualSignature)
  ) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    return Response.json({ error: "Invalid request" }, { status: 400 });
  }
  const payload = localCredentialSyncSchema.safeParse(value);
  if (
    !payload.success ||
    Math.abs(Date.now() - payload.data.createdAtMs) >
      LOCAL_CREDENTIAL_SYNC_MAX_AGE_MS
  ) {
    return Response.json({ error: "Invalid request" }, { status: 400 });
  }
  await createUserTokenStore(app).set(
    "local-cli",
    payload.data.provider,
    payload.data.tokens,
  );
  return new Response(null, { status: 204 });
}
