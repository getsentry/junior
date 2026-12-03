import { spawn } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import { readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

// Lease a fixed public hostname that reaches the egress proxy of one CI eval
// job. New DNS records took minutes to be served (getsentry/junior#1918), so
// the slot records stay and a job only points one at its tunnel. Falls back to
// the Quick Tunnel of `src/eval-egress.ts`. See `evals/github-actions.md`.

const API_URL = "https://api.cloudflare.com/client/v4";
const TUNNEL_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SLOT_PREFIX = /^[a-z0-9][a-z0-9-]*-$/;
// About 12 concurrent PR eval runs of eight jobs. More jobs fall back. The
// base domain zone is on the Free plan, which allows 200 DNS records.
const SLOT_COUNT = 96;
// One PR runs eight eval jobs. A PR's old and new runs can overlap; the cap
// keeps one PR from taking the slots of other PRs.
const SLOTS_PER_OWNER = 8;
const OWNER = /^[a-z0-9]+(-[a-z0-9]+)*$/;
// `src/eval-egress.ts` serves this port when JUNIOR_EVAL_EGRESS_PORT is set.
const EGRESS_PORT = 18787;
// cloudflared answers this path itself, so the check works before evals start.
const CHECK_PATH = "/__junior_eval/tunnel";
// Eval jobs time out after at most 60 minutes. An older slot tunnel lost
// its release.
const STALE_MS = 90 * 60_000;
// A record took minutes to be served (getsentry/junior#1918, #5167).
const RECORD_WARMUP_MS = 10 * 60_000;
// Cloudflare: "An A, AAAA, or CNAME record with that host already exists."
const RECORD_EXISTS = 81053;
const LEASE_ATTEMPTS = 5;
const ROUTE_TIMEOUT_MS = 90_000;
const REQUIRED_ENV = [
  "CLOUDFLARE_API_TOKEN",
  "CLOUDFLARE_ACCOUNT_ID",
  "CLOUDFLARE_ZONE_ID",
  "CLOUDFLARE_TUNNEL_BASE_DOMAIN",
  "CLOUDFLARE_TUNNEL_SLOT_PREFIX",
  "JUNIOR_EVAL_TUNNEL_OWNER",
];

/**
 * Read the slot name prefix and the owner of the job, such as `pr-123`. A
 * slot tunnel is named `<prefix><slot>--<owner>`.
 */
function slotConfig(env) {
  const prefix = env.CLOUDFLARE_TUNNEL_SLOT_PREFIX;
  const owner = env.JUNIOR_EVAL_TUNNEL_OWNER;
  if (!SLOT_PREFIX.test(prefix)) {
    throw new Error(
      `CLOUDFLARE_TUNNEL_SLOT_PREFIX must match ${SLOT_PREFIX}, such as "junior-eval-slot-"`,
    );
  }
  if (!OWNER.test(owner)) {
    throw new Error(`JUNIOR_EVAL_TUNNEL_OWNER must match ${OWNER}`);
  }
  return {
    prefix,
    owner,
    count: SLOT_COUNT,
    // The prefix has only letters, digits, and hyphens: safe in a pattern.
    pattern: new RegExp(
      `^${prefix}([1-9][0-9]*)--(${OWNER.source.slice(1, -1)})$`,
    ),
  };
}

/** Parse a slot tunnel. Return undefined for other tunnels. */
function slotTunnel(slots, tunnel) {
  const match = slots.pattern.exec(tunnel.name);
  const slot = Number(match?.[1]);
  if (!slot || slot > slots.count) return undefined;
  return { ...tunnel, slot, owner: match[2] };
}

function listSlotTunnels(api, env, slots) {
  return api(
    "GET",
    `/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/cfd_tunnel?${query({
      is_deleted: "false",
      include_prefix: slots.prefix,
      per_page: "1000",
    })}`,
  ).then((tunnels) =>
    tunnels.map((tunnel) => slotTunnel(slots, tunnel)).filter(Boolean),
  );
}

/** Run named phases and keep the time of each one. */
function phaseTimer(core, now) {
  const startedAt = now();
  const phases = [];
  return {
    phases,
    total: () => now() - startedAt,
    async time(name, run) {
      const phaseStartedAt = now();
      try {
        return await run();
      } finally {
        const ms = now() - phaseStartedAt;
        phases.push({ name, ms });
        core.info(`Eval tunnel ${name}: ${ms}ms`);
      }
    },
  };
}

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
      const errors = payload.errors ?? [];
      const detail = errors
        .map((error) => `${error.code}: ${error.message}`)
        .join("; ");
      throw Object.assign(
        new Error(
          `Cloudflare ${method} ${apiPath.split("?")[0]}: HTTP ${response.status}${detail ? ` (${detail})` : ""}`,
        ),
        { codes: errors.map((error) => error.code) },
      );
    }
    return payload.result;
  };
}

function query(params) {
  return new URLSearchParams(params).toString();
}

function slotHost(name, env) {
  return `${name}.${env.CLOUDFLARE_TUNNEL_BASE_DOMAIN}`;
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

/**
 * Create the tunnel of a free slot. Return `{ full }` when the owner already
 * holds SLOTS_PER_OWNER slots, and undefined when no slot is free.
 */
async function leaseSlot({ api, env, slots, core, now, random }) {
  const accountId = env.CLOUDFLARE_ACCOUNT_ID;
  const busy = new Set();
  let held = 0;
  for (const tunnel of await listSlotTunnels(api, env, slots)) {
    if (now() - Date.parse(tunnel.created_at) <= STALE_MS) {
      busy.add(tunnel.slot);
      if (tunnel.owner === slots.owner) held += 1;
      continue;
    }
    try {
      await deleteTunnel(api, accountId, tunnel.id);
      core.info(`Removed stale tunnel ${tunnel.name}`);
    } catch (error) {
      core.info(`Kept stale tunnel ${tunnel.name}: ${error.message}`);
      busy.add(tunnel.slot);
    }
  }
  if (held >= SLOTS_PER_OWNER) return { full: true };
  const free = Array.from({ length: slots.count }, (_, index) => index + 1)
    .filter((slot) => !busy.has(slot))
    .map((slot) => ({ slot, order: random() }))
    .sort((left, right) => left.order - right.order)
    .map(({ slot }) => slot);
  for (const slot of free.slice(0, LEASE_ATTEMPTS)) {
    const host = `${slots.prefix}${slot}`;
    const name = `${host}--${slots.owner}`;
    let created;
    try {
      created = await api("POST", `/accounts/${accountId}/cfd_tunnel`, {
        name,
        config_src: "cloudflare",
      });
    } catch (error) {
      core.info(`Slot ${slot} is taken: ${error.message}`);
      continue;
    }
    // Jobs that list at the same time can take one slot, or more slots than
    // the owner may hold. The older tunnels win.
    const live = (await listSlotTunnels(api, env, slots)).toSorted(byCreation);
    const slotHolder = live.find((tunnel) => tunnel.slot === slot);
    const ownerHolders = live
      .filter((tunnel) => tunnel.owner === slots.owner)
      .slice(0, SLOTS_PER_OWNER);
    const lease = { slot, host, name, id: created.id, token: created.token };
    if (
      slotHolder?.id === created.id &&
      ownerHolders.some((tunnel) => tunnel.id === created.id)
    ) {
      return lease;
    }
    await deleteTunnel(api, accountId, created.id);
    if (slotHolder?.id === created.id) return { full: true };
    core.info(`Slot ${slot} went to another job`);
  }
  return undefined;
}

async function findSlotRecord(api, env, name) {
  const [record] = await api(
    "GET",
    `/zones/${env.CLOUDFLARE_ZONE_ID}/dns_records?${query({
      type: "CNAME",
      name: slotHost(name, env),
    })}`,
  );
  return record;
}

async function createSlotRecord(api, env, name, tunnelId) {
  try {
    await api("POST", `/zones/${env.CLOUDFLARE_ZONE_ID}/dns_records`, {
      type: "CNAME",
      name: slotHost(name, env),
      content: `${tunnelId}.cfargotunnel.com`,
      proxied: true,
      ttl: 1,
    });
  } catch (error) {
    // Jobs that start together all create the missing records.
    if (!error.codes?.includes(RECORD_EXISTS)) throw error;
  }
}

/**
 * Point the record of the slot at its tunnel. Return false when the record
 * is missing or new: then create the records of every slot, because a new
 * record is not served at once and an early lookup caches NXDOMAIN.
 */
async function pointSlotRecord(api, env, slots, lease, now) {
  const record = await findSlotRecord(api, env, lease.host);
  if (record && now() - Date.parse(record.created_on) < RECORD_WARMUP_MS) {
    return false;
  }
  if (record) {
    await api(
      "PATCH",
      `/zones/${env.CLOUDFLARE_ZONE_ID}/dns_records/${record.id}`,
      { content: `${lease.id}.cfargotunnel.com`, proxied: true },
    );
    return true;
  }
  for (let slot = 1; slot <= slots.count; slot += 1) {
    const name = `${slots.prefix}${slot}`;
    if (slot === lease.slot || !(await findSlotRecord(api, env, name))) {
      await createSlotRecord(api, env, name, lease.id);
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

/** Stop the connector. Return false when it was not running. */
async function stopCloudflared(pid) {
  try {
    process.kill(pid, "SIGTERM");
  } catch (error) {
    if (error.code === "ESRCH") return false;
    throw error;
  }
  for (let attempt = 0; attempt < 50; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    try {
      process.kill(pid, 0);
    } catch {
      return true;
    }
  }
  process.kill(pid, "SIGKILL");
  return true;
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

async function releaseLease({
  api,
  env,
  core,
  slots,
  lease,
  stopConnector,
  timer,
}) {
  if (lease.pid) {
    const running = await timer.time("stop", () => stopConnector(lease.pid));
    if (running === false) core.warning("cloudflared exited before release");
  }
  await timer.time("delete", async () => {
    // The state file is writable by eval code. Delete only a slot tunnel.
    const tunnel = await api(
      "GET",
      `/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/cfd_tunnel/${lease.id}`,
    );
    if (tunnel.name !== lease.name || !slots.pattern.test(tunnel.name)) {
      throw new Error(`Tunnel ${lease.id} is not ${lease.name}`);
    }
    await deleteTunnel(api, env.CLOUDFLARE_ACCOUNT_ID, lease.id);
  });
  await rm(statePath(env), { force: true });
}

function seconds(ms) {
  return `${(ms / 1000).toFixed(1)}s`;
}

function phaseList(timer) {
  return timer.phases
    .map((phase) => `${phase.name} ${seconds(phase.ms)}`)
    .join(", ");
}

/** Write the phase times to the job summary and a notice, for monitoring. */
async function report(core, { step, name, result, timer }) {
  const message = `Eval tunnel ${step} ${name ?? "-"}: ${result} in ${seconds(timer.total())} (${phaseList(timer)})`;
  core.notice(message, { title: `Eval tunnel ${step}` });
  await core.summary
    .addRaw(
      [
        `**Eval tunnel ${step}**: ${name ?? "-"}, ${result}`,
        "",
        "| Phase | Time |",
        "| --- | --- |",
        ...timer.phases.map(
          (phase) => `| ${phase.name} | ${seconds(phase.ms)} |`,
        ),
        `| total | ${seconds(timer.total())} |`,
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
  const timer = phaseTimer(core, now);
  let slots;
  let lease;
  const fallBack = async (reason) => {
    core.warning(`Using a Quick Tunnel: ${reason}`);
    await report(core, {
      step: "lease",
      name: lease?.name,
      result: `Quick Tunnel (${reason})`,
      timer,
    });
  };
  try {
    slots = slotConfig(env);
    lease = await timer.time("lease", () =>
      leaseSlot({ api, env, slots, core, now, random }),
    );
    if (!lease) {
      await fallBack("no free slot");
      return;
    }
    if (lease.full) {
      lease = undefined;
      await fallBack(`${slots.owner} already holds ${SLOTS_PER_OWNER} slots`);
      return;
    }
    await writeState(env, lease);
    const host = slotHost(lease.host, env);
    await timer.time("configure", () =>
      api(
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
      ),
    );
    const recordReady = await timer.time("record", () =>
      pointSlotRecord(api, env, slots, lease, now),
    );
    if (!recordReady) {
      lease.released = true;
      await releaseLease({
        api,
        env,
        core,
        slots,
        lease,
        stopConnector,
        timer,
      });
      await fallBack("the slot records are new; later jobs use them");
      return;
    }
    const token =
      lease.token ??
      (await timer.time("token", () =>
        api(
          "GET",
          `/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/cfd_tunnel/${lease.id}/token`,
        ),
      ));
    lease.pid = startConnector({
      token,
      env,
      logPath: path.join(env.RUNNER_TEMP, "junior-eval-tunnel.log"),
    });
    await writeState(env, lease);
    const route = await timer.time("route", () =>
      waitForRoute(`https://${host}${CHECK_PATH}`, { fetchImpl, now, sleep }),
    );
    if (!route.ok) {
      lease.released = true;
      await releaseLease({
        api,
        env,
        core,
        slots,
        lease,
        stopConnector,
        timer,
      });
      await fallBack(`https://${host} did not answer (${route.last})`);
      return;
    }
    core.exportVariable("JUNIOR_EVAL_EGRESS_URL", `https://${host}`);
    core.exportVariable("JUNIOR_EVAL_EGRESS_PORT", String(EGRESS_PORT));
    await report(core, {
      step: "lease",
      name: lease.name,
      result: "ready",
      timer,
    });
  } catch (error) {
    // Quick Tunnels still work, so a Cloudflare failure must not fail the job.
    if (lease && !lease.released) {
      await releaseLease({
        api,
        core,
        env,
        slots,
        lease,
        stopConnector,
        timer,
      }).catch((releaseError) => {
        core.warning(`Eval tunnel release failed: ${releaseError.message}`);
      });
    }
    await fallBack(error.message);
  }
}

async function logConnector(core, env) {
  const log = await readFile(
    path.join(env.RUNNER_TEMP, "junior-eval-tunnel.log"),
    "utf8",
  ).catch(() => "");
  if (!log) return;
  const tail = log.trimEnd().split("\n").slice(-200).join("\n");
  core.info(`cloudflared log (last 200 lines):\n${tail}`);
}

/** Stop the connector and delete the tunnel that acquireEvalTunnel leased. */
export async function releaseEvalTunnel({
  core,
  env = process.env,
  fetch: fetchImpl = globalThis.fetch,
  stopConnector = stopCloudflared,
  now = Date.now,
}) {
  if (REQUIRED_ENV.some((key) => !env[key])) return;
  let lease;
  try {
    lease = JSON.parse(await readFile(statePath(env), "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return;
    throw error;
  }
  const slots = slotConfig(env);
  if (!slots.pattern.test(lease.name) || !TUNNEL_ID.test(lease.id)) {
    throw new Error("Eval tunnel state does not name a slot tunnel");
  }
  if (lease.pid !== undefined && !Number.isInteger(lease.pid)) {
    throw new Error("Eval tunnel state has an invalid connector pid");
  }
  await logConnector(core, env);
  const api = cloudflareApi(env, fetchImpl);
  const timer = phaseTimer(core, now);
  let result = "released";
  try {
    await releaseLease({ api, env, core, slots, lease, stopConnector, timer });
  } catch (error) {
    // A lost release only blocks the slot until it is stale.
    core.warning(`Eval tunnel release failed: ${error.message}`);
    result = "failed";
  }
  await report(core, { step: "release", name: lease.name, result, timer });
}
