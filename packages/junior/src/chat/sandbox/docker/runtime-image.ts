import { createHash, randomUUID } from "node:crypto";
import {
  DockerApiError,
  dockerJson,
  dockerOkStream,
  dockerRequest,
  readStream,
} from "@/chat/sandbox/docker/api";
import {
  COMMAND_STATE_DIR,
  runRawExec,
  SANDBOX_USER,
} from "@/chat/sandbox/docker/exec";
import { DOCKER_SANDBOX_LABEL } from "@/chat/sandbox/docker/settings";
import { SANDBOX_WORKSPACE_ROOT } from "@/chat/sandbox/paths";
import type { AppContext } from "@/app/context-types";

// Module overview: build the local image that stands in for a Vercel Sandbox
// image. It matches the parts of `vercel/sandbox/node:24` that Junior uses:
// Ubuntu 26.04, Node 24 in `/usr/local`, `apt-get`, passwordless `sudo`, the
// `ubuntu` user with home `/vercel`, and the workspace directory.

const BASE_IMAGE = { name: "ubuntu", tag: "26.04" };
const RUNTIME_REPOSITORY = "junior-sandbox-runtime";
/**
 * Node.js release for each runtime. Ubuntu 26.04 packages Node 22, so the
 * image installs the official build, as the Vercel image does.
 */
const NODE_RELEASES: Record<
  string,
  { version: string; sha256: { x64: string; arm64: string } }
> = {
  "vercel/sandbox/node:24": {
    version: "24.24.0",
    sha256: {
      x64: "e18f625c59096773a08eabc889e41a9b44a265478ca3ad36441b66f8216dde17",
      arm64: "1d72b6c0f94bed300f455af7a57c373b1b899cf6768c51176b336a200db5de31",
    },
  },
};
const COMMON_PACKAGES = [
  "ca-certificates",
  "curl",
  "git",
  "iptables",
  "openssl",
  "procps",
  // The egress relay runs `socat`. See `relay.ts`.
  "socat",
  "sudo",
  "unzip",
  "xz-utils",
];

function buildScript(runtime: string): string {
  const node = NODE_RELEASES[runtime];
  if (!node) {
    throw new Error(`The Docker sandbox provider has no runtime ${runtime}`);
  }
  const archive = `node-v${node.version}-linux-$arch.tar.xz`;
  return [
    "set -eu",
    "export DEBIAN_FRONTEND=noninteractive",
    "apt-get update",
    `apt-get install -y --no-install-recommends ${COMMON_PACKAGES.join(" ")}`,
    "rm -rf /var/lib/apt/lists/*",
    'case "$(uname -m)" in',
    `  x86_64) arch=x64; sha256=${node.sha256.x64} ;;`,
    `  aarch64) arch=arm64; sha256=${node.sha256.arm64} ;;`,
    '  *) echo "unsupported architecture: $(uname -m)" >&2; exit 1 ;;',
    "esac",
    `curl --fail --location --silent --show-error --output /tmp/node.tar.xz "https://nodejs.org/dist/v${node.version}/${archive}"`,
    'echo "$sha256  /tmp/node.tar.xz" | sha256sum -c - >/dev/null',
    "tar -xJf /tmp/node.tar.xz -C /usr/local --strip-components=1 --no-same-owner",
    "rm /tmp/node.tar.xz",
    `usermod --home /vercel ${SANDBOX_USER}`,
    `mkdir -p ${SANDBOX_WORKSPACE_ROOT}`,
    `chown -R ${SANDBOX_USER}:${SANDBOX_USER} /vercel`,
    `echo '${SANDBOX_USER} ALL=(ALL) NOPASSWD:ALL' > /etc/sudoers.d/${SANDBOX_USER}`,
    `chmod 0440 /etc/sudoers.d/${SANDBOX_USER}`,
    `mkdir -p -m 1777 ${COMMAND_STATE_DIR}`,
  ].join("\n");
}

function runtimeTag(runtime: string): string {
  const hash = createHash("sha256")
    .update(`${BASE_IMAGE.name}:${BASE_IMAGE.tag}\n${buildScript(runtime)}`)
    .digest("hex")
    .slice(0, 12);
  // A Docker tag allows only letters, digits, `_`, `.`, and `-`.
  return `${runtime.replace(/[^\w.-]/g, "-")}-${hash}`;
}

async function imageExists(
  app: Pick<AppContext, "config">,
  reference: string,
): Promise<boolean> {
  try {
    await dockerRequest(app, {
      path: `/images/${encodeURIComponent(reference)}/json`,
    });
    return true;
  } catch (error) {
    if (error instanceof DockerApiError && error.statusCode === 404) {
      return false;
    }
    throw error;
  }
}

async function pullBaseImage(
  app: Pick<AppContext, "config">,
  signal?: AbortSignal,
): Promise<void> {
  const stream = await dockerOkStream(app, {
    method: "POST",
    path: "/images/create",
    query: { fromImage: BASE_IMAGE.name, tag: BASE_IMAGE.tag },
    signal,
  });
  // Pull errors arrive as JSON lines in a 200 response.
  const lines = (await readStream(stream)).toString("utf8").split("\n");
  for (const line of lines) {
    if (!line.trim()) continue;
    const event = JSON.parse(line) as { error?: string };
    if (event.error) throw new Error(`Docker pull failed: ${event.error}`);
  }
}

/**
 * Return the local image for a sandbox runtime. Build it on first use.
 *
 * The tag holds a hash of the build script, so a changed script builds a new
 * image. Two processes may build the same image at once. The last commit wins,
 * and both images work.
 */
export async function ensureRuntimeImage(
  app: Pick<AppContext, "config">,
  runtime: string,
  signal?: AbortSignal,
): Promise<string> {
  const reference = `${RUNTIME_REPOSITORY}:${runtimeTag(runtime)}`;
  if (await imageExists(app, reference)) return reference;

  const base = `${BASE_IMAGE.name}:${BASE_IMAGE.tag}`;
  if (!(await imageExists(app, base))) await pullBaseImage(app, signal);
  const name = `junior-runtime-build-${randomUUID()}`;
  const created = await dockerJson<{ Id: string }>(app, {
    method: "POST",
    path: "/containers/create",
    query: { name },
    body: {
      Image: base,
      Cmd: ["sleep", "infinity"],
      Labels: { [DOCKER_SANDBOX_LABEL]: name },
    },
    signal,
  });
  try {
    await dockerRequest(app, {
      method: "POST",
      path: `/containers/${created.Id}/start`,
      signal,
    });
    const result = await runRawExec(
      app,
      created.Id,
      { cmd: ["sh", "-c", buildScript(runtime)], root: true },
      signal,
    );
    if (result.exitCode !== 0) {
      throw new Error(
        `Docker sandbox runtime ${runtime} build failed (exit ${result.exitCode}): ${result.stderr.slice(-2000)}`,
      );
    }
    const [repo, tag] = reference.split(":");
    await dockerRequest(app, {
      method: "POST",
      path: "/commit",
      query: {
        container: created.Id,
        repo,
        tag,
        changes: `LABEL ${DOCKER_SANDBOX_LABEL}=runtime`,
      },
      signal,
    });
    return reference;
  } finally {
    await dockerRequest(app, {
      method: "DELETE",
      path: `/containers/${created.Id}`,
      query: { force: true, v: true },
    }).catch(() => {
      // Best-effort cleanup of the build container.
    });
  }
}
