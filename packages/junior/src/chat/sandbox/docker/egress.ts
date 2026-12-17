import type { AppContext } from "@/app/context-types";
import dns from "node:dns/promises";
import http from "node:http";
import net from "node:net";
import { Duplex, Readable, pipeline } from "node:stream";
import tls from "node:tls";
import type { KeyObject } from "node:crypto";
import {
  createLeafKey,
  issueLeafCertificate,
  loadEgressCa,
  type EgressCa,
} from "@/chat/sandbox/docker/certificates";
import { dockerJson } from "@/chat/sandbox/docker/api";
import type { SandboxContainer } from "@/chat/sandbox/docker/container";
import { runRawExec } from "@/chat/sandbox/docker/exec";
import {
  ensureEgressRelay,
  RELAY_PROXY_HOST,
  usesEgressRelay,
} from "@/chat/sandbox/docker/relay";
import { dockerSandboxDir } from "@/chat/sandbox/docker/settings";
import { logWarn } from "@/chat/logging";
import { matchesSandboxEgressDomain } from "@/chat/sandbox/egress/policy";
import { executeSandboxEgressRequest } from "@/chat/sandbox/egress/proxy";
import type { SandboxNetworkPolicy } from "@/chat/sandbox/workspace";

const CHAIN = "JUNIOR_EGRESS";
const DIRECT_RANGES = [
  "127.0.0.0/8",
  "10.0.0.0/8",
  "172.16.0.0/12",
  "192.168.0.0/16",
];
const BLOCKED_PASS_THROUGH = new net.BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["224.0.0.0", 3],
] as const) {
  BLOCKED_PASS_THROUGH.addSubnet(address, prefix, "ipv4");
}
for (const [address, prefix] of [
  ["::", 128],
  ["::1", 128],
  ["64:ff9b::", 96],
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
] as const) {
  BLOCKED_PASS_THROUGH.addSubnet(address, prefix, "ipv6");
}
const MAX_PEEK_BYTES = 64 * 1024;
const PEEK_TIMEOUT_MS = 10_000;
const HOP_BY_HOP = new Set([
  "connection",
  "host",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

type EgressPolicy = Exclude<SandboxNetworkPolicy, "allow-all">;

interface Route {
  app: Pick<AppContext, "catalog" | "config" | "plugins" | "sql" | "state">;
  egressId: string;
  name: string;
  policy: EgressPolicy;
}

interface Proxy {
  port: number;
  ca: EgressCa;
  leafKey: KeyObject;
  contexts: Map<string, tls.SecureContext>;
  routes: Map<string, Route>;
}

interface Connection {
  sourceIp: string;
  host: string;
  scheme: "http" | "https";
}

let proxyPromise: Promise<Proxy> | undefined;

export async function egressCaPem(
  app: Pick<AppContext, "config">,
): Promise<string> {
  return (await loadEgressCa(dockerSandboxDir(app))).certPem;
}

function interceptMode(
  route: Route | undefined,
  host: string,
): { mode: "credential" | "trace"; domain: string } | undefined {
  const policy = route?.policy;
  const find = (domains: string[] | undefined) =>
    (domains ?? []).find((domain) => matchesSandboxEgressDomain(host, domain));
  const credentialDomain = find(policy?.credentialEgress?.domains);
  if (credentialDomain) return { mode: "credential", domain: credentialDomain };
  const traceDomain = find(policy?.traceHeaders?.domains);
  if (traceDomain) return { mode: "trace", domain: traceDomain };
  return undefined;
}

function originFormPath(target: string | undefined): string | undefined {
  if (
    !target?.startsWith("/") ||
    target.startsWith("//") ||
    /[\r\n#]/.test(target)
  ) {
    return undefined;
  }
  const url = new URL(target, "http://sandbox-request.local");
  return `${url.pathname}${url.search}`;
}

function parseSni(record: Buffer): string | undefined {
  let offset = 5 + 4 + 2 + 32;
  const read = (bytes: number) => {
    const value = record.readUIntBE(offset, bytes);
    offset += bytes;
    return value;
  };
  const skip = (lengthBytes: number) => {
    const length = read(lengthBytes);
    offset += length;
  };
  try {
    skip(1);
    skip(2);
    skip(1);
    const extensionsLength = read(2);
    const end = offset + extensionsLength;
    while (offset + 4 <= end) {
      const type = read(2);
      const length = read(2);
      if (type === 0) {
        offset += 3;
        const nameLength = read(2);
        return record.toString("ascii", offset, offset + nameLength);
      }
      offset += length;
    }
  } catch {}
  return undefined;
}

function peek(socket: net.Socket): Promise<{
  data: Buffer;
  host?: string | undefined;
  scheme: "http" | "https";
}> {
  return new Promise((resolve, reject) => {
    let data = Buffer.alloc(0);
    const timer = setTimeout(
      () => finish(new Error("peek timeout")),
      PEEK_TIMEOUT_MS,
    );
    const finish = (error?: Error, host?: string) => {
      clearTimeout(timer);
      socket.off("data", onData);
      socket.off("error", finish);
      socket.pause();
      if (error) reject(error);
      else resolve({ data, host, scheme: data[0] === 0x16 ? "https" : "http" });
    };
    const onData = (chunk: Buffer) => {
      data = Buffer.concat([data, chunk]);
      if (data[0] === 0x16) {
        if (data.length < 5) return;
        const end = 5 + data.readUInt16BE(3);
        if (data.length >= end)
          return finish(undefined, parseSni(data.subarray(0, end)));
      } else {
        const head = data.indexOf("\r\n\r\n");
        if (head >= 0) {
          const match = /^host:[ \t]*([^\r\n:]+)/im.exec(
            data.toString("latin1", 0, head),
          );
          return finish(undefined, match?.[1]?.trim());
        }
      }
      if (data.length > MAX_PEEK_BYTES)
        finish(new Error("request head too large"));
    };
    socket.on("data", onData);
    socket.once("error", finish);
  });
}

function requestHeaders(rawHeaders: string[]): Headers {
  const headers = new Headers();
  for (let index = 0; index + 1 < rawHeaders.length; index += 2) {
    const name = rawHeaders[index] ?? "";
    if (HOP_BY_HOP.has(name.toLowerCase())) continue;
    headers.append(name, rawHeaders[index + 1] ?? "");
  }
  return headers;
}

export async function writeResponse(
  response: Response,
  res: http.ServerResponse,
) {
  const headers: Record<string, string | string[]> = {};
  for (const [name, value] of response.headers) {
    if (name !== "set-cookie" && !HOP_BY_HOP.has(name)) headers[name] = value;
  }
  const cookies = response.headers.getSetCookie();
  if (cookies.length > 0) headers["set-cookie"] = cookies;
  res.writeHead(response.status, headers);
  if (!response.body) return void res.end();
  // pipeline() destroys the response when the upstream body errors; a bare
  // .pipe() leaves the source "error" event unhandled and crashes the process.
  pipeline(Readable.fromWeb(response.body as never), res, () => {});
}

async function forwardWithTraceHeaders(
  request: Request,
  route: Route,
): Promise<Response> {
  const headers = new Headers(request.headers);
  for (const [name, value] of Object.entries(
    route.policy.traceHeaders?.headers ?? {},
  )) {
    headers.set(name, value);
  }
  const upstream = await fetch(request.url, {
    method: request.method,
    headers,
    body: request.body,
    redirect: "manual",
    duplex: "half",
  } as RequestInit);
  const responseHeaders = new Headers(upstream.headers);
  responseHeaders.delete("content-encoding");
  responseHeaders.delete("content-length");
  return new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: responseHeaders,
  });
}

async function handleRequest(
  proxy: Proxy,
  connection: Connection,
  req: http.IncomingMessage,
  res: http.ServerResponse,
) {
  const route = proxy.routes.get(connection.sourceIp);
  const host = req.headers.host?.split(":")[0]?.toLowerCase();
  if (host !== connection.host) {
    res.writeHead(421).end("Host does not match the TLS server name");
    return;
  }
  const intercept = interceptMode(route, host);
  if (!route || !intercept) {
    res.writeHead(403).end("Sandbox egress route is gone");
    return;
  }
  if (intercept.mode === "credential" && connection.scheme !== "https") {
    res.writeHead(403).end("Credentialed egress requires HTTPS");
    return;
  }
  const path = originFormPath(req.url);
  if (!path) {
    res.writeHead(400).end("Request target must be a path");
    return;
  }
  const upstreamUrl = new URL(
    `${connection.scheme}://${intercept.domain}${path}`,
  );
  const hasBody = req.method !== "GET" && req.method !== "HEAD";
  const request = new Request(upstreamUrl, {
    method: req.method,
    headers: requestHeaders(req.rawHeaders),
    ...(hasBody
      ? { body: Readable.toWeb(req) as ReadableStream, duplex: "half" }
      : undefined),
  });
  const response =
    intercept.mode === "credential"
      ? await executeSandboxEgressRequest(route.app, {
          request,
          egressId: route.egressId,
          upstreamUrl,
          credentialToken: route.policy.credentialEgress?.credentialToken,
        })
      : await forwardWithTraceHeaders(request, route);
  await writeResponse(response, res);
}

function secureContext(proxy: Proxy, host: string): tls.SecureContext {
  let context = proxy.contexts.get(host);
  if (!context) {
    context = tls.createSecureContext({
      key: proxy.leafKey.export({ type: "pkcs8", format: "pem" }),
      cert: issueLeafCertificate(proxy.ca, host, proxy.leafKey),
    });
    proxy.contexts.set(host, context);
  }
  return context;
}

async function ownsAddress(route: Route, sourceIp: string): Promise<boolean> {
  try {
    const details = await dockerJson<{
      State: { Running: boolean };
      NetworkSettings: { Networks: Record<string, { IPAddress: string }> };
    }>(route.app, { path: `/containers/${route.egressId}/json` });
    return (
      details.State.Running &&
      details.NetworkSettings.Networks[route.name]?.IPAddress === sourceIp
    );
  } catch {
    return false;
  }
}

function replay(socket: net.Socket, data: Buffer): Duplex {
  const stream = new Duplex({
    read() {
      socket.resume();
    },
    write(chunk, encoding, callback) {
      // oxlint-disable-next-line typescript/no-unsafe-argument
      socket.write(chunk, encoding, callback);
    },
    final(callback) {
      socket.end(callback);
    },
    destroy(error, callback) {
      socket.destroy(error ?? undefined);
      callback(error);
    },
  });
  stream.push(data);
  socket.on("data", (chunk) => {
    if (!stream.push(chunk)) socket.pause();
  });
  socket.on("end", () => stream.push(null));
  socket.on("error", (error) => stream.destroy(error));
  return stream;
}

async function publicAddress(host: string): Promise<string | undefined> {
  const records = await dns
    .lookup(host, { all: true, verbatim: true })
    .catch(() => []);
  const blocked = records.some((record) =>
    BLOCKED_PASS_THROUGH.check(
      record.address,
      record.family === 6 ? "ipv6" : "ipv4",
    ),
  );
  return blocked ? undefined : records[0]?.address;
}

function passThrough(
  socket: net.Socket,
  data: Buffer,
  host: string,
  port: number,
) {
  const upstream = net.connect({ host, port }, () => {
    upstream.write(data);
    socket.pipe(upstream);
    upstream.pipe(socket);
    socket.resume();
  });
  upstream.on("error", () => socket.destroy());
  socket.on("error", () => upstream.destroy());
}

function directSource(socket: net.Socket): string {
  return (socket.remoteAddress ?? "").replace(/^::ffff:/, "");
}

function relaySource(proxy: Proxy, socket: tls.TLSSocket): string {
  const egressId = socket.getPeerCertificate().subject?.CN;
  for (const [sourceIp, route] of proxy.routes) {
    if (route.egressId === egressId) return sourceIp;
  }
  return "";
}

async function handleConnection(
  proxy: Proxy,
  server: http.Server,
  connections: WeakMap<object, Connection>,
  socket: net.Socket,
  sourceIp: string,
) {
  const route = proxy.routes.get(sourceIp);
  if (!route || !(await ownsAddress(route, sourceIp))) {
    logWarn("sandbox.egress.docker.unknown_source", {
      "client.address": socket.remoteAddress ?? "",
    });
    socket.destroy();
    return;
  }
  const { data, host: rawHost, scheme } = await peek(socket);
  const host = rawHost?.toLowerCase();
  if (!host) {
    socket.destroy();
    return;
  }
  if (!interceptMode(route, host)) {
    const address = await publicAddress(host);
    if (!address) {
      logWarn("sandbox.egress.docker.pass_through_blocked", {
        "server.address": host,
      });
      socket.destroy();
      return;
    }
    passThrough(socket, data, address, scheme === "https" ? 443 : 80);
    return;
  }
  const replayed = replay(socket, data);
  const target =
    scheme === "https"
      ? new tls.TLSSocket(replayed, {
          isServer: true,
          secureContext: secureContext(proxy, host),
          ALPNProtocols: ["http/1.1"],
        })
      : replayed;
  connections.set(target, { sourceIp, host, scheme });
  target.on("error", () => socket.destroy());
  server.emit("connection", target);
}

async function startProxy(app: Pick<AppContext, "config">): Promise<Proxy> {
  const proxy: Proxy = {
    port: 0,
    ca: await loadEgressCa(dockerSandboxDir(app)),
    leafKey: createLeafKey(),
    contexts: new Map(),
    routes: new Map(),
  };
  const connections = new WeakMap<object, Connection>();
  const server = http.createServer((req, res) => {
    const connection = connections.get(req.socket);
    if (!connection) return void res.writeHead(500).end();
    handleRequest(proxy, connection, req, res).catch((error: unknown) => {
      logWarn("sandbox.egress.docker.request_failed", {
        "error.message": error instanceof Error ? error.message : String(error),
      });
      if (!res.headersSent) res.writeHead(502);
      res.end();
    });
  });
  const handle = (socket: net.Socket, sourceIp: string) =>
    handleConnection(proxy, server, connections, socket, sourceIp).catch(() =>
      socket.destroy(),
    );
  const listener = usesEgressRelay()
    ? tls.createServer(
        {
          key: proxy.leafKey.export({ type: "pkcs8", format: "pem" }),
          cert: issueLeafCertificate(proxy.ca, RELAY_PROXY_HOST, proxy.leafKey),
          ca: proxy.ca.certPem,
          requestCert: true,
          rejectUnauthorized: true,
        },
        (socket) => void handle(socket, relaySource(proxy, socket)),
      )
    : net.createServer((socket) => void handle(socket, directSource(socket)));
  await new Promise<void>((resolve, reject) => {
    listener.once("error", reject);
    listener.listen(0, "0.0.0.0", () => resolve());
  });
  listener.unref();
  proxy.port = (listener.address() as net.AddressInfo).port;
  return proxy;
}

function getProxy(app: Pick<AppContext, "config">): Promise<Proxy> {
  proxyPromise ??= startProxy(app).catch((error: unknown) => {
    proxyPromise = undefined;
    throw error;
  });
  return proxyPromise;
}

function rulesScript(target?: string): string {
  const lines = [
    "set -eu",
    `iptables -t nat -N ${CHAIN} 2>/dev/null || iptables -t nat -F ${CHAIN}`,
    `iptables -t nat -C OUTPUT -j ${CHAIN} 2>/dev/null || iptables -t nat -A OUTPUT -j ${CHAIN}`,
    `iptables -t nat -C PREROUTING ! -i eth0 -j ${CHAIN} 2>/dev/null || iptables -t nat -A PREROUTING ! -i eth0 -j ${CHAIN}`,
  ];
  if (target) {
    for (const range of DIRECT_RANGES) {
      lines.push(`iptables -t nat -A ${CHAIN} -d ${range} -j RETURN`);
    }
    for (const port of [80, 443]) {
      lines.push(
        `iptables -t nat -A ${CHAIN} -p tcp --dport ${port} -j DNAT --to-destination ${target}`,
      );
    }
  }
  return lines.join("\n");
}

function hasDomains(policy: EgressPolicy): boolean {
  return Boolean(
    policy.credentialEgress?.domains.length ||
    policy.traceHeaders?.domains.length,
  );
}

export async function applyEgressPolicy(
  app: Pick<AppContext, "catalog" | "config" | "plugins" | "sql" | "state">,
  container: SandboxContainer,
  policy: SandboxNetworkPolicy,
): Promise<void> {
  let target: string | undefined;
  if (policy !== "allow-all" && hasDomains(policy)) {
    const proxy = await getProxy(app);
    proxy.routes.set(container.ip, {
      app,
      egressId: container.id,
      name: container.name,
      policy,
    });
    target = usesEgressRelay()
      ? await ensureEgressRelay(app, container, proxy.ca, proxy.port)
      : `${container.gateway}:${proxy.port}`;
  } else if (proxyPromise) {
    (await proxyPromise).routes.delete(container.ip);
  }
  const result = await runRawExec(app, container.id, {
    cmd: ["sh", "-c", rulesScript(target)],
    root: true,
  });
  if (result.exitCode !== 0) {
    throw new Error(
      `Could not apply the sandbox network policy: ${result.stderr.trim()}`,
    );
  }
}
