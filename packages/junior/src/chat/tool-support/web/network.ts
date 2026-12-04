import dns from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { Readable } from "node:stream";
import {
  FETCH_ACCEPT,
  FETCH_TIMEOUT_MS,
  USER_AGENT,
} from "@/chat/tool-support/web/constants";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split(".").map((chunk) => Number.parseInt(chunk, 10));
  const [first, second] = parts;
  if (
    parts.length !== 4 ||
    first === undefined ||
    second === undefined ||
    parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)
  ) {
    return true;
  }

  if (first === 10 || first === 127) return true;
  if (first === 169 && second === 254) return true;
  if (first === 172 && second >= 16 && second <= 31) return true;
  if (first === 192 && second === 168) return true;
  if (first === 0) return true;
  return false;
}

function parseMappedIpv4FromIpv6(mapped: string): string | undefined {
  if (net.isIP(mapped) === 4) {
    return mapped;
  }

  const hexMatch = mapped.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
  const [, highHex, lowHex] = hexMatch ?? [];
  if (!highHex || !lowHex) {
    return undefined;
  }

  const high = Number.parseInt(highHex, 16);
  const low = Number.parseInt(lowHex, 16);
  return `${(high >> 8) & 0xff}.${high & 0xff}.${(low >> 8) & 0xff}.${low & 0xff}`;
}

function isPrivateIpv6(ip: string): boolean {
  const normalized = ip.toLowerCase();
  if (
    normalized === "::1" ||
    normalized.startsWith("fc") ||
    normalized.startsWith("fd")
  ) {
    return true;
  }

  // Link-local unicast is fe80::/10, not only fe80::/16.
  if (normalized.startsWith("fe")) {
    const third = normalized[2];
    if (third === "8" || third === "9" || third === "a" || third === "b") {
      return true;
    }
  }

  // IPv4-mapped IPv6 loopback/private ranges must be treated as private.
  if (normalized.startsWith("::ffff:")) {
    const mapped = normalized.slice("::ffff:".length);
    const mappedIpv4 = parseMappedIpv4FromIpv6(mapped);
    if (mappedIpv4 && isPrivateIpv4(mappedIpv4)) {
      return true;
    }
  }

  return false;
}

type ResolvedAddress = {
  address: string;
  family: 4 | 6;
};

type ResolvedAddresses = [ResolvedAddress, ...ResolvedAddress[]];

/** Resolve every address of a hostname, like `dns.lookup` with `all`. */
export type HostnameLookup = (
  hostname: string,
) => Promise<Array<{ address: string; family: number }>>;

/** Resolve hostnames with the system resolver. */
export const systemHostnameLookup: HostnameLookup = (hostname) =>
  dns.lookup(hostname, { all: true, verbatim: true });

function normalizeHostname(hostname: string): string {
  const lowered = hostname.toLowerCase();
  if (lowered.startsWith("[") && lowered.endsWith("]")) {
    return lowered.slice(1, -1);
  }
  return lowered;
}

async function resolvePublicHostname(
  hostname: string,
  lookup: HostnameLookup,
): Promise<ResolvedAddresses> {
  const records = await lookup(hostname);
  const deduped = new Map<string, ResolvedAddress>();
  for (const record of records) {
    const family = record.family === 6 ? 6 : 4;
    if (family === 4 && isPrivateIpv4(record.address)) {
      throw new ToolInputError(
        "Resolved to a private IPv4 address. Use a public URL.",
      );
    }
    if (family === 6 && isPrivateIpv6(record.address)) {
      throw new ToolInputError(
        "Resolved to a private IPv6 address. Use a public URL.",
      );
    }
    deduped.set(`${family}:${record.address}`, {
      address: record.address,
      family,
    });
  }

  const [first, ...rest] = deduped.values();
  if (!first) {
    throw new ToolInputError("Could not resolve hostname. Check the URL.");
  }
  return [first, ...rest];
}

async function resolvePinnedAddresses(
  url: URL,
  lookup: HostnameLookup,
): Promise<ResolvedAddresses | undefined> {
  const hostname = normalizeHostname(url.hostname);
  if (net.isIP(hostname) !== 0) {
    return undefined;
  }
  return resolvePublicHostname(hostname, lookup);
}

function createPinnedLookup(resolved: ResolvedAddresses) {
  const [fallback] = resolved;
  return (
    _hostname: string,
    options: { family?: number | "IPv4" | "IPv6"; all?: boolean },
    callback: (
      error: NodeJS.ErrnoException | null,
      address: string | Array<{ address: string; family: number }>,
      family?: number,
    ) => void,
  ) => {
    if (options?.all) {
      callback(
        null,
        resolved.map((entry) => ({
          address: entry.address,
          family: entry.family,
        })),
      );
      return;
    }

    const requestedFamilyRaw = options?.family ?? 0;
    const requestedFamily =
      requestedFamilyRaw === "IPv4"
        ? 4
        : requestedFamilyRaw === "IPv6"
          ? 6
          : requestedFamilyRaw;
    const selected =
      resolved.find(
        (entry) => requestedFamily === 0 || entry.family === requestedFamily,
      ) ?? fallback;
    callback(null, selected.address, selected.family);
  };
}

async function fetchWithPinnedLookup(
  url: URL,
  resolved: ResolvedAddresses | undefined,
  signal: AbortSignal,
): Promise<Response> {
  if (!resolved) {
    return fetch(url, {
      method: "GET",
      redirect: "manual",
      signal,
      headers: {
        accept: FETCH_ACCEPT,
        "user-agent": USER_AGENT,
      },
    });
  }

  const client = url.protocol === "https:" ? https : http;
  const lookup = createPinnedLookup(resolved);
  return new Promise<Response>((resolve, reject) => {
    const request = client.request(
      {
        protocol: url.protocol,
        hostname: url.hostname,
        ...(url.port ? { port: url.port } : undefined),
        path: `${url.pathname}${url.search}`,
        method: "GET",
        lookup,
        ...(url.protocol === "https:"
          ? { servername: url.hostname }
          : undefined),
        headers: {
          accept: FETCH_ACCEPT,
          "user-agent": USER_AGENT,
          "accept-encoding": "identity",
        },
      },
      (response) => {
        response.on("close", () => {
          signal.removeEventListener("abort", onAbort);
        });
        try {
          const headers = new Headers();
          const rawHeaders = response.rawHeaders;
          for (let i = 0; i + 1 < rawHeaders.length; i += 2) {
            headers.append(rawHeaders[i] ?? "", rawHeaders[i + 1] ?? "");
          }

          const rawStatus = response.statusCode ?? 500;
          const status = rawStatus >= 200 && rawStatus <= 599 ? rawStatus : 502;
          const hasBody = ![204, 205, 304].includes(status);
          if (!hasBody) {
            response.resume();
          }
          // Stream the body so readers can stop at a byte limit instead of
          // holding the whole page in memory.
          resolve(
            new Response(
              hasBody
                ? (Readable.toWeb(response) as ReadableStream<Uint8Array>)
                : null,
              { status, headers },
            ),
          );
        } catch (error) {
          response.destroy();
          reject(error);
        }
      },
    );

    const onAbort = () => {
      request.destroy(new Error("fetch timed out"));
    };
    signal.addEventListener("abort", onAbort, { once: true });

    request.on("error", (error) => {
      signal.removeEventListener("abort", onAbort);
      reject(error);
    });

    request.end();
  });
}

/** Parse `rawUrl`, and reject it unless it is http(s) to public addresses. */
export async function assertPublicUrl(
  rawUrl: string,
  lookup: HostnameLookup,
): Promise<URL> {
  const parsed = new URL(rawUrl);

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new ToolInputError("Only http(s) URLs are allowed");
  }

  const hostname = normalizeHostname(parsed.hostname);
  if (
    hostname === "localhost" ||
    hostname === "0.0.0.0" ||
    hostname.endsWith(".local") ||
    hostname.endsWith(".internal")
  ) {
    throw new ToolInputError(
      "Local/private hostnames are blocked. Use a public URL.",
    );
  }

  const hostIpType = net.isIP(hostname);
  if (hostIpType === 4 && isPrivateIpv4(hostname)) {
    throw new ToolInputError(
      "Private IPv4 addresses are blocked. Use a public URL.",
    );
  }
  if (hostIpType === 6 && isPrivateIpv6(hostname)) {
    throw new ToolInputError(
      "Private IPv6 addresses are blocked. Use a public URL.",
    );
  }

  if (hostIpType === 0) {
    await resolvePublicHostname(hostname, lookup);
  }

  return parsed;
}

export async function withTimeout<T>(
  task: Promise<T>,
  timeoutMs: number,
  label: string,
  options?: { onTimeout?: () => void },
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`${label} timed out`));
      try {
        options?.onTimeout?.();
      } catch {
        // Timeout semantics must not depend on cleanup success.
      }
    }, timeoutMs);
  });

  try {
    return await Promise.race([task, timeoutPromise]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Fetch `url` pinned to its checked addresses, and follow public redirects. */
export async function fetchTextWithRedirects(
  url: URL,
  redirectsLeft: number,
  lookup: HostnameLookup,
): Promise<Response> {
  const abortController = new AbortController();
  const timer = setTimeout(() => abortController.abort(), FETCH_TIMEOUT_MS);
  const resolved = await resolvePinnedAddresses(url, lookup);
  const response = await fetchWithPinnedLookup(
    url,
    resolved,
    abortController.signal,
  ).finally(() => clearTimeout(timer));

  const isRedirect = response.status >= 300 && response.status < 400;
  if (!isRedirect) {
    return response;
  }
  await response.body?.cancel();

  if (redirectsLeft <= 0) {
    throw new ToolInputError("Too many redirects. Use another URL.");
  }

  const location = response.headers.get("location");
  if (!location) {
    throw new ToolInputError("Redirect missing location. Use another URL.");
  }

  const nextUrl = new URL(location, url);
  const safeUrl = await assertPublicUrl(nextUrl.toString(), lookup);
  return fetchTextWithRedirects(safeUrl, redirectsLeft - 1, lookup);
}

/**
 * Read at most `maxBytes` of a response body within the fetch timeout. A
 * longer body is cut at the limit, and a slow body fails. Both cancel the rest
 * of the body, so the connection stops downloading.
 */
export async function readResponseBytes(
  response: Response,
  maxBytes: number,
): Promise<{ bytes: Buffer; truncated: boolean }> {
  if (!response.body) {
    return { bytes: Buffer.alloc(0), truncated: false };
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    // Cancel ends the pending read. A cancel failure must not hide the timeout.
    reader.cancel().catch(() => undefined);
  }, FETCH_TIMEOUT_MS);

  try {
    while (true) {
      // oxlint-disable-next-line no-await-in-loop -- A stream reader gives each chunk after the one before.
      const { value, done } = await reader.read();
      if (timedOut) {
        throw new Error("read timed out");
      }
      if (done) {
        return { bytes: Buffer.concat(chunks), truncated: false };
      }

      const room = maxBytes - total;
      if (value.byteLength > room) {
        chunks.push(value.subarray(0, room));
        // oxlint-disable-next-line no-await-in-loop -- This runs once, and then the loop stops.
        await reader.cancel();
        return { bytes: Buffer.concat(chunks), truncated: true };
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    clearTimeout(timer);
  }
}
