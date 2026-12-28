import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import {
  DockerApiError,
  dockerJson,
  dockerRequest,
} from "@/chat/sandbox/docker/api";
import { runRawExec, SANDBOX_USER } from "@/chat/sandbox/docker/exec";
import {
  DOCKER_SANDBOX_LABEL,
  dockerSandboxExtraCaFile,
} from "@/chat/sandbox/docker/settings";
import { packTar } from "@/chat/sandbox/tar";
import { SANDBOX_WORKSPACE_ROOT } from "@/chat/sandbox/paths";
import { sleep } from "@/chat/sleep";
import { mapBounded } from "@/fan-out";
import type { BaseContext } from "@/base-context";

const SUBNET_PREFIX = "10.213";
const CA_ANCHOR = "/usr/local/share/ca-certificates/junior-docker-sandbox.crt";
const SYSTEM_CA_BUNDLE = "/etc/ssl/certs/ca-certificates.crt";
const CA_BUNDLE_ENV = [
  "NODE_EXTRA_CA_CERTS",
  "REQUESTS_CA_BUNDLE",
  "SSL_CERT_FILE",
  "CURL_CA_BUNDLE",
  "AWS_CA_BUNDLE",
];
const READY_TIMEOUT_MS = 30_000;
const READY_POLL_MS = 100;

const INIT_SCRIPT = `set -u
rm -f /var/run/docker.pid /run/junior/ready
mkdir -p /run/junior
echo $(( $(date +%s) + JUNIOR_SANDBOX_TIMEOUT_SECONDS )) > /run/junior/deadline
cut -d' ' -f22 /proc/1/stat > /run/junior/ready
trap 'exit 0' TERM INT
while :; do
  deadline=$(cat /run/junior/deadline 2>/dev/null || echo 0)
  [ "$(date +%s)" -ge "$deadline" ] && exit 0
  sleep 2 & wait $!
done
`;

export interface SandboxContainer {
  id: string;
  name: string;
  ip: string;
  gateway: string;
  startedAtMs: number;
}

interface ContainerInspect {
  Id: string;
  Name: string;
  State: { Running: boolean; StartedAt: string };
  NetworkSettings: {
    Networks: Record<string, { IPAddress: string; Gateway: string }>;
  };
}

export interface CreateContainerInput {
  name: string;
  image: string;
  timeoutMs: number;
  persistent: boolean;
  vcpus?: number | undefined;
  signal?: AbortSignal | undefined;
}

function isStatus(error: unknown, status: number): boolean {
  return error instanceof DockerApiError && error.statusCode === status;
}

export function egressRelayName(name: string): string {
  return `${name}-egress`;
}

export function newSandboxName(): string {
  return `junior-${randomUUID()}`;
}

async function listSandboxResources<T>(
  app: Pick<BaseContext, "config">,
  kind: "containers" | "networks",
): Promise<T[]> {
  return await dockerJson<T[]>(app, {
    path: kind === "containers" ? "/containers/json" : "/networks",
    query: {
      ...(kind === "containers" ? { all: true } : undefined),
      filters: JSON.stringify({ label: [DOCKER_SANDBOX_LABEL] }),
    },
  });
}

async function pruneNetworks(app: Pick<BaseContext, "config">): Promise<void> {
  const containers = await listSandboxResources<{
    Labels: Record<string, string>;
  }>(app, "containers");
  const used = new Set(
    containers.map((container) => container.Labels[DOCKER_SANDBOX_LABEL]),
  );
  const networks = await listSandboxResources<{
    Name: string;
    Labels: Record<string, string>;
  }>(app, "networks");
  await mapBounded(
    networks.filter(
      (network) => !used.has(network.Labels[DOCKER_SANDBOX_LABEL]),
    ),
    async (network) => {
      await forceRemove(app, egressRelayName(network.Name));
      await removeNetwork(app, network.Name);
    },
  );
}

async function createNetwork(
  app: Pick<BaseContext, "config">,
  name: string,
  signal?: AbortSignal,
) {
  await pruneNetworks(app);
  const networks = await listSandboxResources<{
    IPAM: { Config: Array<{ Subnet?: string }> | null };
  }>(app, "networks");
  const taken = new Set(
    networks.flatMap((network) =>
      (network.IPAM.Config ?? []).map((config) => config.Subnet),
    ),
  );
  for (let index = 0; index < 256; index += 1) {
    const subnet = `${SUBNET_PREFIX}.${index}.0/24`;
    if (taken.has(subnet)) continue;
    try {
      // oxlint-disable-next-line no-await-in-loop -- Try the next free subnet only after the one before fails.
      await dockerJson(app, {
        method: "POST",
        path: "/networks/create",
        body: {
          Name: name,
          Driver: "bridge",
          CheckDuplicate: true,
          IPAM: { Config: [{ Subnet: subnet }] },
          Labels: { [DOCKER_SANDBOX_LABEL]: name },
        },
        signal,
      });
      return;
    } catch (error) {
      if (error instanceof DockerApiError && /overlap/i.test(error.message)) {
        continue;
      }
      throw error;
    }
  }
  throw new Error(`No free ${SUBNET_PREFIX}.x.0/24 subnet for sandbox ${name}`);
}

async function removeNetwork(
  app: Pick<BaseContext, "config">,
  name: string,
): Promise<void> {
  try {
    await dockerRequest(app, {
      method: "DELETE",
      path: `/networks/${encodeURIComponent(name)}`,
    });
  } catch (error) {
    if (!isStatus(error, 404)) throw error;
  }
}

async function inspect(
  app: Pick<BaseContext, "config">,
  name: string,
  signal?: AbortSignal,
) {
  return await dockerJson<ContainerInspect>(app, {
    path: `/containers/${encodeURIComponent(name)}/json`,
    signal,
  });
}

function toContainer(details: ContainerInspect): SandboxContainer {
  const name = details.Name.replace(/^\//, "");
  const network = details.NetworkSettings.Networks[name];
  if (!network?.IPAddress) {
    throw new Error(`Sandbox container ${name} has no address on its network`);
  }
  return {
    id: details.Id,
    name,
    ip: network.IPAddress,
    gateway: network.Gateway,
    startedAtMs: Date.parse(details.State.StartedAt),
  };
}

async function waitUntilReady(
  app: Pick<BaseContext, "config">,
  id: string,
  signal?: AbortSignal,
) {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    // oxlint-disable-next-line no-await-in-loop -- Poll until the container is ready.
    const result = await runRawExec(
      app,
      id,
      {
        cmd: [
          "sh",
          "-c",
          `[ "$(cat /run/junior/ready 2>/dev/null)" = "$(cut -d' ' -f22 /proc/1/stat)" ]`,
        ],
        root: true,
      },
      signal,
    );
    if (result.exitCode === 0) return;
    // oxlint-disable-next-line no-await-in-loop -- Wait before the next readiness check.
    await sleep(READY_POLL_MS, signal);
  }
  throw new Error(`Sandbox container ${id} did not become ready`);
}

async function caCertificates(
  app: Pick<BaseContext, "config">,
  egressCaPem: string,
): Promise<string> {
  const extraFile = dockerSandboxExtraCaFile(app);
  const extra = extraFile ? await fs.readFile(extraFile, "utf8") : "";
  return `${egressCaPem.trim()}\n${extra.trim()}\n`;
}

async function trustEgressCa(
  app: Pick<BaseContext, "config">,
  id: string,
  egressCaPem: string,
) {
  await dockerRequest(app, {
    method: "PUT",
    path: `/containers/${id}/archive`,
    query: { path: "/" },
    body: packTar([
      {
        path: `${CA_ANCHOR.slice(1)}.new`,
        content: Buffer.from(await caCertificates(app, egressCaPem)),
        mode: 0o644,
        uid: 0,
        gid: 0,
      },
    ]),
  });
  const result = await runRawExec(app, id, {
    cmd: [
      "sh",
      "-c",
      [
        "set -eu",
        `if cmp -s ${CA_ANCHOR}.new ${CA_ANCHOR}; then rm ${CA_ANCHOR}.new; exit 0; fi`,
        `mv ${CA_ANCHOR}.new ${CA_ANCHOR}`,
        "update-ca-certificates",
      ].join("\n"),
    ],
    root: true,
  });
  if (result.exitCode !== 0) {
    throw new Error(`Could not trust the egress CA: ${result.stderr}`);
  }
}

async function start(
  app: Pick<BaseContext, "config">,
  name: string,
  signal?: AbortSignal,
) {
  try {
    await dockerRequest(app, {
      method: "POST",
      path: `/containers/${encodeURIComponent(name)}/start`,
      signal,
    });
  } catch (error) {
    if (!isStatus(error, 304)) throw error;
  }
}

export async function createContainer(
  app: Pick<BaseContext, "config">,
  input: CreateContainerInput,
  egressCaPem: string,
): Promise<SandboxContainer> {
  await createNetwork(app, input.name, input.signal);
  try {
    await dockerJson(app, {
      method: "POST",
      path: "/containers/create",
      query: { name: input.name },
      body: {
        Image: input.image,
        Cmd: ["sh", "-c", INIT_SCRIPT],
        User: "root",
        WorkingDir: SANDBOX_WORKSPACE_ROOT,
        Env: [
          `JUNIOR_SANDBOX_TIMEOUT_SECONDS=${Math.ceil(input.timeoutMs / 1000)}`,
          ...CA_BUNDLE_ENV.map((name) => `${name}=${SYSTEM_CA_BUNDLE}`),
        ],
        Labels: { [DOCKER_SANDBOX_LABEL]: input.name },
        HostConfig: {
          Init: true,
          Privileged: true,
          AutoRemove: !input.persistent,
          NetworkMode: input.name,
          Mounts: [{ Type: "volume", Target: "/var/lib/docker" }],
          ...(input.vcpus ? { NanoCpus: input.vcpus * 1e9 } : undefined),
        },
      },
      signal: input.signal,
    });
  } catch (error) {
    await removeNetwork(app, input.name).catch(() => undefined);
    throw error;
  }
  try {
    await start(app, input.name, input.signal);
    const details = await inspect(app, input.name, input.signal);
    await waitUntilReady(app, details.Id, input.signal);
    await trustEgressCa(app, details.Id, egressCaPem);
    return toContainer(details);
  } catch (error) {
    await removeContainer(app, input.name).catch(() => undefined);
    throw error;
  }
}

export async function getContainer(
  app: Pick<BaseContext, "config">,
  name: string,
  egressCaPem: string,
  signal?: AbortSignal,
): Promise<SandboxContainer> {
  let details = await inspect(app, name, signal);
  if (!details.State.Running) {
    await start(app, name, signal);
    details = await inspect(app, name, signal);
  }
  await waitUntilReady(app, details.Id, signal);
  await trustEgressCa(app, details.Id, egressCaPem);
  return toContainer(details);
}

async function forceRemove(
  app: Pick<BaseContext, "config">,
  name: string,
): Promise<void> {
  try {
    await dockerRequest(app, {
      method: "DELETE",
      path: `/containers/${encodeURIComponent(name)}`,
      query: { force: true, v: true },
    });
  } catch (error) {
    if (!isStatus(error, 404) && !isStatus(error, 409)) throw error;
  }
}

export async function removeContainer(
  app: Pick<BaseContext, "config">,
  name: string,
): Promise<void> {
  await forceRemove(app, name);
  await forceRemove(app, egressRelayName(name));
  await removeNetwork(app, name);
}

export async function stopContainer(
  app: Pick<BaseContext, "config">,
  container: Pick<SandboxContainer, "id" | "name">,
): Promise<void> {
  try {
    await dockerRequest(app, {
      method: "POST",
      path: `/containers/${container.id}/stop`,
      query: { t: 5 },
    });
  } catch (error) {
    if (!isStatus(error, 304) && !isStatus(error, 404)) throw error;
  }
  await forceRemove(app, egressRelayName(container.name));
}

export async function keepDeadlineAtLeast(
  app: Pick<BaseContext, "config">,
  id: string,
  untilMs: number,
): Promise<void> {
  const until = Math.ceil(untilMs / 1000);
  const result = await runRawExec(app, id, {
    cmd: [
      "sh",
      "-c",
      `d=$(cat /run/junior/deadline); [ "$d" -ge ${until} ] || echo ${until} > /run/junior/deadline`,
    ],
    root: true,
  });
  if (result.exitCode !== 0) {
    throw new Error(`Could not extend sandbox timeout: ${result.stderr}`);
  }
}

export async function keepContainerRunningUntil(
  app: Pick<BaseContext, "config">,
  name: string,
  untilMs: number,
): Promise<boolean> {
  let details: ContainerInspect;
  try {
    details = await inspect(app, name);
  } catch (error) {
    if (isStatus(error, 404)) return false;
    throw error;
  }
  if (!details.State.Running) return false;
  await keepDeadlineAtLeast(app, details.Id, untilMs);
  return true;
}

export const SANDBOX_FILE_OWNER = { uid: 1000, gid: 1000, user: SANDBOX_USER };
