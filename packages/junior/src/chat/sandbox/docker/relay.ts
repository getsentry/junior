import {
  DockerApiError,
  dockerJson,
  dockerRequest,
} from "@/chat/sandbox/docker/api";
import {
  createLeafKey,
  issueLeafCertificate,
  type EgressCa,
} from "@/chat/sandbox/docker/certificates";
import {
  egressRelayName,
  type SandboxContainer,
} from "@/chat/sandbox/docker/container";
import { ensureRuntimeImage } from "@/chat/sandbox/docker/runtime-image";
import { DOCKER_SANDBOX_LABEL } from "@/chat/sandbox/docker/settings";
import { packTar } from "@/chat/sandbox/tar";
import { SANDBOX_RUNTIME } from "@/chat/sandbox/snapshot/runtime";
import type { AppContext } from "@/app/context-types";

export const RELAY_PROXY_HOST = "host.docker.internal";
const RELAY_PORT = 15080;
const RELAY_DIR = "/run/junior-relay";
const TARGET_LABEL = "dev.junior.sandbox.relay-target";

interface RelayInspect {
  Id: string;
  State: { Running: boolean };
  Config: { Labels: Record<string, string> };
  NetworkSettings: { Networks: Record<string, { IPAddress: string }> };
}

export function usesEgressRelay(): boolean {
  return process.platform !== "linux";
}

async function inspectRelay(
  app: Pick<AppContext, "config">,
  name: string,
): Promise<RelayInspect | undefined> {
  try {
    return await dockerJson<RelayInspect>(app, {
      path: `/containers/${encodeURIComponent(name)}/json`,
    });
  } catch (error) {
    if (error instanceof DockerApiError && error.statusCode === 404) {
      return undefined;
    }
    throw error;
  }
}

function relayAddress(container: SandboxContainer, relay: RelayInspect) {
  const ip = relay.NetworkSettings.Networks[container.name]?.IPAddress;
  if (!ip) throw new Error(`Egress relay of ${container.name} has no address`);
  return `${ip}:${RELAY_PORT}`;
}

function relayFiles(ca: EgressCa, container: SandboxContainer): Buffer {
  const key = createLeafKey();
  const files = {
    "client.pem": issueLeafCertificate(ca, container.id, key),
    "client-key.pem": key.export({ type: "pkcs8", format: "pem" }).toString(),
    "ca.pem": ca.certPem,
  };
  return packTar(
    Object.entries(files).map(([file, content]) => ({
      path: `${RELAY_DIR.slice(1)}/${file}`,
      content: Buffer.from(content),
      mode: 0o600,
      uid: 0,
      gid: 0,
    })),
  );
}

export async function ensureEgressRelay(
  app: Pick<AppContext, "config">,
  container: SandboxContainer,
  ca: EgressCa,
  proxyPort: number,
): Promise<string> {
  const name = egressRelayName(container.name);
  const existing = await inspectRelay(app, name);
  if (
    existing?.State.Running &&
    existing.Config.Labels[TARGET_LABEL] === String(proxyPort)
  ) {
    return relayAddress(container, existing);
  }
  if (existing) {
    await dockerRequest(app, {
      method: "DELETE",
      path: `/containers/${existing.Id}`,
      query: { force: true },
    });
  }
  const created = await dockerJson<{ Id: string }>(app, {
    method: "POST",
    path: "/containers/create",
    query: { name },
    body: {
      Image: await ensureRuntimeImage(app, SANDBOX_RUNTIME),
      Cmd: [
        "socat",
        `TCP-LISTEN:${RELAY_PORT},fork,reuseaddr`,
        `OPENSSL:${RELAY_PROXY_HOST}:${proxyPort},cert=${RELAY_DIR}/client.pem,key=${RELAY_DIR}/client-key.pem,cafile=${RELAY_DIR}/ca.pem`,
      ],
      User: "root",
      Labels: {
        [DOCKER_SANDBOX_LABEL]: `relay:${container.name}`,
        [TARGET_LABEL]: String(proxyPort),
      },
      HostConfig: {
        NetworkMode: container.name,
        ExtraHosts: [`${RELAY_PROXY_HOST}:host-gateway`],
      },
    },
  });
  await dockerRequest(app, {
    method: "PUT",
    path: `/containers/${created.Id}/archive`,
    query: { path: "/" },
    body: relayFiles(ca, container),
  });
  await dockerRequest(app, {
    method: "POST",
    path: `/containers/${created.Id}/start`,
  });
  const started = await inspectRelay(app, created.Id);
  if (!started?.State.Running) {
    throw new Error(`Egress relay of ${container.name} did not start`);
  }
  return relayAddress(container, started);
}
