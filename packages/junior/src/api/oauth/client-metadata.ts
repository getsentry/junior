import https from "node:https";
import net from "node:net";
import * as z from "zod";
import { LOOPBACK_HOSTNAMES } from "@/api/public-origin";
import { isPublicAddress, publicAddressLookup } from "@/net/public-address";
import { oauthStateKey, readRecord, sha256Hex, type OAuthState } from "./state";

const CLIENT_ID_MAX_LENGTH = 2_000;
const CLIENT_METADATA_MAX_BYTES = 5 * 1024;
const CLIENT_METADATA_TIMEOUT_MS = 5_000;
const CLIENT_METADATA_CACHE_TTL_MS = 5 * 60 * 1000;
const INVALID_CLIENT_CACHE_TTL_MS = 60 * 1000;

const clientMetadataDocumentSchema = z.object({
  client_id: z.string(),
  client_name: z.string().trim().min(1).max(200).optional(),
  redirect_uris: z.array(z.string().max(CLIENT_ID_MAX_LENGTH)).min(1).max(20),
  token_endpoint_auth_method: z.literal("none").optional(),
});

const mcpClientSchema = z
  .object({
    clientId: z.string().min(1),
    name: z.string().min(1).optional(),
    redirectUris: z.array(z.string()).min(1),
  })
  .strict();

const invalidClientSchema = z.object({ invalid: z.literal(true) }).strict();

const cachedClientSchema = z.union([mcpClientSchema, invalidClientSchema]);

type McpClient = z.output<typeof mcpClientSchema>;

export const JUNIOR_IOS_CLIENT: McpClient = {
  clientId: "https://junior.sentry.dev/clients/ios",
  name: "iOS app",
  redirectUris: ["junior-ios://oauth/callback"],
};

function parseClientId(value: string): URL | undefined {
  if (value.length > CLIENT_ID_MAX_LENGTH || value.includes("#")) {
    return undefined;
  }
  const url = URL.parse(value);
  if (!url) return undefined;
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  if (
    url.href !== value ||
    url.protocol !== "https:" ||
    url.pathname === "/" ||
    url.username ||
    url.password ||
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    (net.isIP(hostname) !== 0 && !isPublicAddress(hostname))
  ) {
    return undefined;
  }
  return url;
}

function fetchClientMetadataDocument(url: URL): Promise<unknown> {
  return new Promise((resolve) => {
    const request = https.request(
      url,
      {
        headers: { accept: "application/json" },
        agent: false,
        lookup: publicAddressLookup,
        method: "GET",
        signal: AbortSignal.timeout(CLIENT_METADATA_TIMEOUT_MS),
      },
      (response) => {
        if (response.statusCode !== 200) {
          request.destroy();
          resolve(undefined);
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        response.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > CLIENT_METADATA_MAX_BYTES) {
            request.destroy();
            resolve(undefined);
            return;
          }
          chunks.push(chunk);
        });
        response.on("end", () => {
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
          } catch {
            resolve(undefined);
          }
        });
        response.on("error", () => resolve(undefined));
      },
    );
    request.on("error", () => resolve(undefined));
    request.end();
  });
}

export async function resolveMcpClient(
  state: OAuthState,
  clientId: string,
): Promise<McpClient | undefined> {
  if (clientId === JUNIOR_IOS_CLIENT.clientId) return JUNIOR_IOS_CLIENT;
  const url = parseClientId(clientId);
  if (!url) return undefined;
  const key = oauthStateKey("client", sha256Hex(clientId));
  const cached = await readRecord(state, key, cachedClientSchema);
  if (cached) return "invalid" in cached ? undefined : cached;

  const parsed = clientMetadataDocumentSchema.safeParse(
    await fetchClientMetadataDocument(url),
  );
  if (!parsed.success || parsed.data.client_id !== clientId) {
    await state.set(key, { invalid: true }, INVALID_CLIENT_CACHE_TTL_MS);
    return undefined;
  }
  const client: McpClient = {
    clientId,
    name: parsed.data.client_name,
    redirectUris: parsed.data.redirect_uris,
  };
  await state.set(key, client, CLIENT_METADATA_CACHE_TTL_MS);
  return client;
}

function isLoopbackHttp(url: URL): boolean {
  return url.protocol === "http:" && LOOPBACK_HOSTNAMES.includes(url.hostname);
}

export function redirectUriMatches(
  client: McpClient,
  requested: string,
): boolean {
  if (client.clientId === JUNIOR_IOS_CLIENT.clientId) {
    return JUNIOR_IOS_CLIENT.redirectUris.includes(requested);
  }
  const registered = client.redirectUris;
  const url = URL.parse(requested);
  if (
    !url ||
    requested.includes("#") ||
    (url.protocol !== "https:" && !isLoopbackHttp(url))
  ) {
    return false;
  }
  return registered.some((entry) => {
    if (entry === requested) return true;
    if (!isLoopbackHttp(url)) return false;
    const candidate = URL.parse(entry);
    return (
      candidate !== null &&
      isLoopbackHttp(candidate) &&
      candidate.hostname === url.hostname &&
      candidate.pathname === url.pathname &&
      candidate.search === url.search
    );
  });
}
