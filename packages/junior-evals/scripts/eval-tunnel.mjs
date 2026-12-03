import { spawn } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import { readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

// Lease a fixed public hostname that reaches the egress proxy of one CI eval
// job. New DNS records took minutes to be served (getsentry/junior#1918), so
// the slot records stay and a job only points one at its tunnel. Falls back to
// the Quick Tunnel of `src/eval-egress.ts`. See `evals/github-actions.md`.

const API_URL = "https://api.cloudflare.com/client/v4";
const SLOT_COUNT = 24;
const SLOT_PREFIX = "junior-eval-slot-";
const SLOT_NAME = /^junior-eval-slot-([1-9][0-9]*)$/;
const TUNNEL_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// `src/eval-egress.ts` serves this port when JUNIOR_EVAL_EGRESS_PORT is set.
const EGRESS_PORT = 18787;
// cloudflared answers this path itself, so the check works before evals start.
const CHECK_PATH = "/__junior_eval/tunnel";
// Eval jobs time out after 30 minutes. An older slot tunnel lost its release.
const STALE_MS = 60 * 60_000;
const LEASE_ATTEMPTS = 5;
const ROUTE_TIMEOUT_MS = 90_000;
const REQUIRED_ENV = [
  "CLOUDFLARE_API_TOKEN",
  "CLOUDFLARE_ACCOUNT_ID",
  "CLOUDFLARE_ZONE_ID",
  "CLOUDFLARE_TUNNEL_BASE_DOMAIN",
];

function cloudflareApi(env, fetchImpl) {
  return async (method, apiPath, body) => {
    const headers = { Authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}` };
    if (body) headers["Content-Type"] = "application/json";
    const response = await fetchImpl(`${API_URL}${apiPath}`, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || payload.success !== true) {
      const detail = (payload.errors ?? [])
        .map((error) => `${error.code}: ${error.message}`)
        .join("; ");
      throw new Error(
        `Cloudflare ${method} ${apiPath.split("?")[0]}: HTTP ${response.status}${detail ? ` (${detail})` : ""}`,
      );
    }
    return payload.result;
  };
}

function query(params) {
  return new URLSearchParams(params).toString();
}

function slotName(slot) {
  return `${SLOT_PREFIX}${slot}`;
}

function slotHost(slot, env) {
  return `${slotName(slot)}.${env.CLOUDFLARE_TUNNEL_BASE_DOMAIN}`;
}

function byCreation(left, right) {
  return (
    Date.parse(left.created_at) - Date.parse(right.created_at) ||
    left.id.localeCompare(right.id)
  );
}

async function deleteTunnel(api, accountId, tunnelId) {
  await api(
    "DELETE",
    `/accounts/${accountId}/cfd_tunnel/${tunnelId}/connections`,
  );
  await api("DELETE", `/accounts/${accountId}/cfd_tunnel/${tunnelId}`);
}

/** Create the tunnel of a free slot. Return undefined when none is free. */
async function leaseSlot({ api, env, core, now, random }) {
  const accountId = env.CLOUDFLARE_ACCOUNT_ID;
  const tunnels = await api(
    "GET",
    `/accounts/${accountId}/cfd_tunnel?${query({
      is_deleted: "false",
      include_prefix: SLOT_PREFIX,
      per_page: "1000",
    })}`,
  );
  const busy = new Set();
  for (const tunnel of tunnels) {
    const slot = Number(SLOT_NAME.exec(tunnel.name)?.[1]);
    if (!slot) continue;
    if (now() - Date.parse(tunnel.created_at) <= STALE_MS) {
      busy.add(slot);
      continue;
    }
    try {
      await deleteTunnel(api, accountId, tunnel.id);
      core.info(`Removed stale tunnel ${tunnel.name}`);
    } catch (error) {
      core.info(`Kept stale tunnel ${tunnel.name}: ${error.message}`);
      busy.add(slot);
    }
  }
  const free = Array.from({ length: SLOT_COUNT }, (_, index) => index + 1)
    .filter((slot) => !busy.has(slot))
    .map((slot) => ({ slot, order: random() }))
    .sort((left, right) => left.order - right.order)
    .map(({ slot }) => slot);
  for (const slot of free.slice(0, LEASE_ATTEMPTS)) {
    const name = slotName(slot);
    let created;
    try {
      created = await api("POST", `/accounts/${accountId}/cfd_tunnel`, {
        name,
        config_src: "cloudflare",
      });
    } catch (error) {
      // Another job can take the slot between the list and this create.
      core.info(`Slot ${slot} is taken: ${error.message}`);
      continue;
    }
    // Two jobs can create the same name. The older tunnel keeps the slot.
    const holders = await api(
      "GET",
      `/accounts/${accountId}/cfd_tunnel?${query({ is_deleted: "false", name })}`,
    );
    const [owner] = holders.toSorted(byCreation);
    if (owner?.id === created.id) {
      return { slot, name, id: created.id, token: created.token };
    }
    core.info(`Slot ${slot} went to another job`);
    await deleteTunnel(api, accountId, created.id);
  }
  return undefined;
}

async function findSlotRecord(api, env, slot) {
  const [record] = await api(
    "GET",
    `/zones/${env.CLOUDFLARE_ZONE_ID}/dns_records?${query({
      type: "CNAME",
      name: slotHost(slot, env),
    })}`,
  );
  return record;
}

async function createSlotRecord(api, env, slot, tunnelId) {
  await api("POST", `/zones/${env.CLOUDFLARE_ZONE_ID}/dns_records`, {
    type: "CNAME",
    name: slotHost(slot, env),
    content: `${tunnelId}.cfargotunnel.com`,
    proxied: true,
    ttl: 1,
  });
}

/**
 * Point the record of the slot at its tunnel. Return false when the record
 * is new: then create the records of every slot, because a new record is not
 * served at once and an early lookup caches NXDOMAIN for 30 minutes.
 */
async function pointSlotRecord(api, env, lease) {
  const record = await findSlotRecord(api, env, lease.slot);
  if (record) {
    await api(
      "PATCH",
      `/zones/${env.CLOUDFLARE_ZONE_ID}/dns_records/${record.id}`,
      { content: `${lease.id}.cfargotunnel.com`, proxied: true },
    );
    return true;
  }
  for (let slot = 1; slot <= SLOT_COUNT; slot += 1) {
    if (slot === lease.slot || !(await findSlotRecord(api, env, slot))) {
      await createSlotRecord(api, env, slot, lease.id);
    }
  }
  return false;
}

function startCloudflared({ token, env, logPath }) {
  const log = openSync(logPath, "a");
  try {
    const child = spawn(
      "cloudflared",
      [
        "tunnel",
        "--no-autoupdate",
        "--protocol",
        "http2",
        "--loglevel",
        "info",
        "--grace-period",
        "1s",
        "run",
      ],
      {
        detached: true,
        stdio: ["ignore", log, log],
        // Later steps run eval code as this user, so give the connector only
        // its tunnel token, not the API token.
        env: { PATH: env.PATH, HOME: env.HOME, TUNNEL_TOKEN: token },
      },
    );
    // A failed spawn reports here and leaves `pid` unset.
    child.once("error", () => {});
    if (!child.pid) throw new Error("cloudflared did not start");
    child.unref();
    return child.pid;
  } finally {
    closeSync(log);
  }
}

async function stopCloudflared(pid) {
  try {
    process.kill(pid, "SIGTERM");
  } catch (error) {
    if (error.code === "ESRCH") return;
    throw error;
  }
  for (let attempt = 0; attempt < 50; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    try {
      process.kill(pid, 0);
    } catch {
      return;
    }
  }
  process.kill(pid, "SIGKILL");
}

async function waitForRoute(url, { fetchImpl, now, sleep }) {
  const deadline = now() + ROUTE_TIMEOUT_MS;
  let last = "no response";
  while (now() < deadline) {
    try {
      const response = await fetchImpl(url, {
        redirect: "manual",
        signal: AbortSignal.timeout(5_000),
      });
      await response.body?.cancel();
      if (response.status === 204) return { ok: true };
      last = `HTTP ${response.status}`;
    } catch (error) {
      last = error.cause?.code ?? error.message;
    }
    await sleep(1_000);
  }
  return { ok: false, last };
}

function statePath(env) {
  return path.join(env.RUNNER_TEMP, "junior-eval-tunnel.json");
}

async function writeState(env, lease) {
  const { token: _token, ...state } = lease;
  await writeFile(statePath(env), JSON.stringify(state), { mode: 0o600 });
}

async function releaseLease({ api, env, lease, stopConnector }) {
  if (lease.pid) await stopConnector(lease.pid);
  // The state file is writable by eval code. Delete only a slot tunnel.
  const tunnel = await api(
    "GET",
    `/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/cfd_tunnel/${lease.id}`,
  );
  if (tunnel.name !== lease.name || !SLOT_NAME.test(tunnel.name)) {
    throw new Error(`Tunnel ${lease.id} is not ${lease.name}`);
  }
  await deleteTunnel(api, env.CLOUDFLARE_ACCOUNT_ID, lease.id);
  await rm(statePath(env), { force: true });
}

function seconds(ms) {
  return `${(ms / 1000).toFixed(1)}s`;
}

async function report(core, row) {
  await core.summary
    .addRaw(
      [
        "| Eval tunnel | Result | Lease | Record | Route | Total |",
        "| --- | --- | --- | --- | --- | --- |",
        `| ${row.name ?? "-"} | ${row.result} | ${row.lease ?? "-"} | ${row.record ?? "-"} | ${row.route ?? "-"} | ${row.total} |`,
        "",
      ].join("\n"),
    )
    .write();
}

/**
 * Lease a tunnel slot and export JUNIOR_EVAL_EGRESS_URL and _PORT for the
 * eval step. On any failure, export nothing so the evals use a Quick Tunnel.
 */
export async function acquireEvalTunnel({
  core,
  env = process.env,
  fetch: fetchImpl = globalThis.fetch,
  startConnector = startCloudflared,
  stopConnector = stopCloudflared,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now = Date.now,
  random = Math.random,
}) {
  const missing = REQUIRED_ENV.filter((key) => !env[key]);
  if (missing.length > 0) {
    core.info(`Using a Quick Tunnel: ${missing.join(", ")} not set`);
    return;
  }
  const api = cloudflareApi(env, fetchImpl);
  const startedAt = now();
  const elapsed = () => seconds(now() - startedAt);
  const fallBack = async (row, reason) => {
    core.warning(`Using a Quick Tunnel: ${reason}`);
    await report(core, {
      ...row,
      result: `Quick Tunnel: ${reason}`,
      total: elapsed(),
    });
  };
  let lease;
  try {
    lease = await leaseSlot({ api, env, core, now, random });
    if (!lease) {
      await fallBack({}, "no free slot");
      return;
    }
    await writeState(env, lease);
    const row = { name: lease.name, lease: elapsed() };
    const host = slotHost(lease.slot, env);
    await api(
      "PUT",
      `/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/cfd_tunnel/${lease.id}/configurations`,
      {
        config: {
          ingress: [
            {
              hostname: host,
              path: `^${CHECK_PATH}$`,
              service: "http_status:204",
            },
            { hostname: host, service: `http://127.0.0.1:${EGRESS_PORT}` },
            { service: "http_status:404" },
          ],
        },
      },
    );
    const recordReady = await pointSlotRecord(api, env, lease);
    row.record = recordReady ? "updated" : "created";
    if (!recordReady) {
      await releaseLease({ api, env, lease, stopConnector });
      lease = undefined;
      await fallBack(row, "created the slot records; later jobs use them");
      return;
    }
    const token =
      lease.token ??
      (await api(
        "GET",
        `/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/cfd_tunnel/${lease.id}/token`,
      ));
    const routeStartedAt = now();
    lease.pid = startConnector({
      token,
      env,
      logPath: path.join(env.RUNNER_TEMP, "junior-eval-tunnel.log"),
    });
    await writeState(env, lease);
    const route = await waitForRoute(`https://${host}${CHECK_PATH}`, {
      fetchImpl,
      now,
      sleep,
    });
    row.route = seconds(now() - routeStartedAt);
    if (!route.ok) {
      await releaseLease({ api, env, lease, stopConnector });
      lease = undefined;
      await fallBack(row, `https://${host} did not answer (${route.last})`);
      return;
    }
    core.exportVariable("JUNIOR_EVAL_EGRESS_URL", `https://${host}`);
    core.exportVariable("JUNIOR_EVAL_EGRESS_PORT", String(EGRESS_PORT));
    core.notice(
      `Eval tunnel ${lease.name} ready in ${elapsed()} (lease ${row.lease}, route ${row.route})`,
    );
    await report(core, { ...row, result: "ready", total: elapsed() });
  } catch (error) {
    // Quick Tunnels still work, so a Cloudflare failure must not fail the job.
    if (lease) {
      await releaseLease({ api, env, lease, stopConnector }).catch(
        (releaseError) => {
          core.warning(`Eval tunnel release failed: ${releaseError.message}`);
        },
      );
    }
    await fallBack({ name: lease?.name }, error.message);
  }
}

/** Stop the connector and delete the tunnel that acquireEvalTunnel leased. */
export async function releaseEvalTunnel({
  core,
  env = process.env,
  fetch: fetchImpl = globalThis.fetch,
  stopConnector = stopCloudflared,
}) {
  if (REQUIRED_ENV.some((key) => !env[key])) return;
  let lease;
  try {
    lease = JSON.parse(await readFile(statePath(env), "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return;
    throw error;
  }
  if (!SLOT_NAME.test(lease.name) || !TUNNEL_ID.test(lease.id)) {
    throw new Error("Eval tunnel state does not name a slot tunnel");
  }
  if (lease.pid !== undefined && !Number.isInteger(lease.pid)) {
    throw new Error("Eval tunnel state has an invalid connector pid");
  }
  const api = cloudflareApi(env, fetchImpl);
  try {
    await releaseLease({ api, env, lease, stopConnector });
    core.info(`Released eval tunnel ${lease.name}`);
  } catch (error) {
    // A lost release only blocks the slot until it is stale.
    core.warning(`Eval tunnel release failed: ${error.message}`);
  }
}
