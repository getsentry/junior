import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { acquireEvalTunnel, releaseEvalTunnel } from "./eval-tunnel.mjs";

const SLOTS = 96;
const HOUR_MS = 60 * 60_000;

/** An in-memory Cloudflare API and edge for one account and zone. */
function fakeCloudflare({ records = true, routes = true } = {}) {
  let clock = Date.parse("2026-12-03T12:00:00Z");
  let nextId = 1;
  const state = { tunnels: [], records: [], connectors: new Map(), calls: [] };
  const uuid = () =>
    `00000000-0000-4000-8000-${String(nextId++).padStart(12, "0")}`;
  const ok = (result) => Response.json({ success: true, errors: [], result });
  const fail = (status, message) =>
    Response.json(
      { success: false, errors: [{ code: 1000, message }] },
      { status },
    );
  if (records) {
    for (let slot = 1; slot <= SLOTS; slot += 1) {
      state.records.push({
        id: `record-${slot}`,
        name: `junior-eval-slot-${slot}.example.com`,
        content: "old.cfargotunnel.com",
        created_on: new Date(clock - 2 * HOUR_MS).toISOString(),
      });
    }
  }
  const addTunnel = (name, createdAt = clock) => {
    clock += 1;
    const tunnel = {
      id: uuid(),
      name,
      created_at: new Date(createdAt).toISOString(),
    };
    state.tunnels.push(tunnel);
    return tunnel;
  };
  const fetch = async (input, options = {}) => {
    const url = new URL(input);
    const method = options.method ?? "GET";
    if (url.hostname !== "api.cloudflare.com") {
      // The edge: a slot answers when its record points at a running tunnel.
      const record = state.records.find((entry) => entry.name === url.hostname);
      const tunnelId = record?.content.replace(".cfargotunnel.com", "");
      const live = routes && state.connectors.has(tunnelId);
      return new Response(null, { status: live ? 204 : 530 });
    }
    assert.equal(options.headers.Authorization, "Bearer cf-token");
    const route = url.pathname.replace("/client/v4", "");
    state.calls.push(`${method} ${route}`);
    const body = options.body ? JSON.parse(options.body) : undefined;
    let match;
    if (route === "/accounts/acct/cfd_tunnel" && method === "GET") {
      const name = url.searchParams.get("name");
      const prefix = url.searchParams.get("include_prefix") ?? "";
      return ok(
        state.tunnels.filter((tunnel) =>
          name ? tunnel.name === name : tunnel.name.startsWith(prefix),
        ),
      );
    }
    if (route === "/accounts/acct/cfd_tunnel" && method === "POST") {
      assert.equal(body.config_src, "cloudflare");
      return ok({ ...addTunnel(body.name), token: `token-${body.name}` });
    }
    if (
      (match = /^\/accounts\/acct\/cfd_tunnel\/([^/]+)(\/.*)?$/.exec(route))
    ) {
      const [, id, rest = ""] = match;
      const tunnel = state.tunnels.find((entry) => entry.id === id);
      if (!tunnel) return fail(404, "tunnel not found");
      if (rest === "" && method === "GET") return ok(tunnel);
      if (rest === "" && method === "DELETE") {
        state.tunnels = state.tunnels.filter((entry) => entry !== tunnel);
        return ok(tunnel);
      }
      if (rest === "/connections" && method === "DELETE") return ok(null);
      if (rest === "/configurations" && method === "PUT") {
        tunnel.ingress = body.config.ingress;
        return ok({});
      }
    }
    if (route === "/zones/zone/dns_records" && method === "GET") {
      assert.equal(url.searchParams.get("type"), "CNAME");
      const name = url.searchParams.get("name");
      return ok(state.records.filter((record) => record.name === name));
    }
    if (route === "/zones/zone/dns_records" && method === "POST") {
      assert.equal(body.proxied, true);
      if (state.records.some((record) => record.name === body.name)) {
        return Response.json(
          {
            success: false,
            errors: [{ code: 81053, message: "record already exists" }],
          },
          { status: 400 },
        );
      }
      state.records.push({
        id: `record-${nextId++}`,
        created_on: new Date(clock).toISOString(),
        ...body,
      });
      return ok({});
    }
    if (
      (match = /^\/zones\/zone\/dns_records\/(.+)$/.exec(route)) &&
      method === "PATCH"
    ) {
      const record = state.records.find((entry) => entry.id === match[1]);
      record.content = body.content;
      return ok(record);
    }
    return fail(400, `unexpected ${method} ${route}`);
  };
  return {
    state,
    fetch,
    addTunnel,
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
  };
}

function fakeCore() {
  const core = { exported: {}, warnings: [], notices: [], summaries: [] };
  core.info = () => {};
  core.warning = (message) => core.warnings.push(message);
  core.notice = (message) => core.notices.push(message);
  core.exportVariable = (name, value) => {
    core.exported[name] = value;
  };
  core.summary = {
    addRaw(markdown) {
      core.summaries.push(markdown);
      return core.summary;
    },
    write: async () => core.summary,
  };
  return core;
}

async function job(t, cloudflare, { owner = "pr-1", ...overrides } = {}) {
  const runnerTemp = await mkdtemp(path.join(tmpdir(), "eval-tunnel-test-"));
  t.after(() => rm(runnerTemp, { recursive: true, force: true }));
  let pid = 1000;
  const stopped = [];
  const deps = {
    core: fakeCore(),
    env: {
      CLOUDFLARE_API_TOKEN: "cf-token",
      CLOUDFLARE_ACCOUNT_ID: "acct",
      CLOUDFLARE_ZONE_ID: "zone",
      CLOUDFLARE_TUNNEL_BASE_DOMAIN: "example.com",
      CLOUDFLARE_TUNNEL_SLOT_PREFIX: "junior-eval-slot-",
      JUNIOR_EVAL_TUNNEL_OWNER: owner,
      PATH: "/usr/bin",
      HOME: "/home/runner",
      RUNNER_TEMP: runnerTemp,
    },
    fetch: cloudflare.fetch,
    now: cloudflare.now,
    sleep: cloudflare.sleep,
    random: () => 0,
    startConnector: ({ token, env }) => {
      assert.equal(env.CLOUDFLARE_API_TOKEN, "cf-token");
      const tunnel = cloudflare.state.tunnels.find(
        (entry) => token === `token-${entry.name}`,
      );
      cloudflare.state.connectors.set(tunnel.id, pid);
      return pid++;
    },
    stopConnector: async (stoppedPid) => {
      stopped.push(stoppedPid);
      for (const [id, running] of cloudflare.state.connectors) {
        if (running === stoppedPid) cloudflare.state.connectors.delete(id);
      }
    },
    ...overrides,
  };
  return {
    deps,
    stopped,
    statePath: path.join(runnerTemp, "junior-eval-tunnel.json"),
  };
}

test("leases a free slot, reclaims a stale one, and releases it", async (t) => {
  const cloudflare = fakeCloudflare();
  cloudflare.addTunnel("junior-eval-slot-1--pr-2");
  cloudflare.addTunnel(
    "junior-eval-slot-2--pr-2",
    cloudflare.now() - 2 * HOUR_MS,
  );
  cloudflare.addTunnel("unrelated-tunnel");
  const { deps, stopped, statePath } = await job(t, cloudflare);

  await acquireEvalTunnel(deps);

  assert.deepEqual(deps.core.warnings, []);
  assert.deepEqual(deps.core.exported, {
    JUNIOR_EVAL_EGRESS_URL: "https://junior-eval-slot-2.example.com",
    JUNIOR_EVAL_EGRESS_PORT: "18787",
  });
  const leased = cloudflare.state.tunnels.filter(
    (tunnel) => tunnel.name === "junior-eval-slot-2--pr-1",
  );
  assert.equal(leased.length, 1);
  assert.equal(
    cloudflare.state.records.find((record) => record.id === "record-2").content,
    `${leased[0].id}.cfargotunnel.com`,
  );
  assert.equal(leased[0].ingress.at(-2).service, "http://127.0.0.1:18787");
  assert.match(
    deps.core.notices[0],
    /^Eval tunnel lease junior-eval-slot-2--pr-1: ready in \S+ \(lease \S+, configure \S+, record \S+, route \S+\)$/,
  );
  const saved = JSON.parse(await readFile(statePath, "utf8"));
  assert.equal(saved.token, undefined);

  await releaseEvalTunnel(deps);

  assert.deepEqual(stopped, [saved.pid]);
  assert.match(
    deps.core.notices[1],
    /^Eval tunnel release junior-eval-slot-2--pr-1: released in \S+ \(stop \S+, delete \S+\)$/,
  );
  assert.deepEqual(
    cloudflare.state.tunnels.map((tunnel) => tunnel.name),
    ["junior-eval-slot-1--pr-2", "unrelated-tunnel"],
  );
  await assert.rejects(readFile(statePath), { code: "ENOENT" });
});

test("gives one slot to one job when two jobs create its tunnel", async (t) => {
  const cloudflare = fakeCloudflare();
  const first = await job(t, cloudflare);
  const second = await job(t, cloudflare);

  await Promise.all([
    acquireEvalTunnel(first.deps),
    acquireEvalTunnel(second.deps),
  ]);

  const urls = [first, second].map(
    ({ deps }) => deps.core.exported.JUNIOR_EVAL_EGRESS_URL,
  );
  assert.equal(new Set(urls).size, 2);
  const names = cloudflare.state.tunnels.map((tunnel) => tunnel.name);
  assert.equal(new Set(names).size, names.length);
});

test("gives one pull request at most eight slots", async (t) => {
  const cloudflare = fakeCloudflare();
  const jobs = await Promise.all(
    Array.from({ length: 10 }, () =>
      job(t, cloudflare, { random: Math.random }),
    ),
  );
  const other = await job(t, cloudflare, { owner: "pr-2" });

  await Promise.all(jobs.map(({ deps }) => acquireEvalTunnel(deps)));
  await acquireEvalTunnel(other.deps);

  const leased = jobs.filter(
    ({ deps }) => deps.core.exported.JUNIOR_EVAL_EGRESS_URL,
  );
  assert.equal(leased.length, 8);
  for (const { deps } of jobs) {
    if (deps.core.exported.JUNIOR_EVAL_EGRESS_URL) continue;
    assert.match(deps.core.warnings.at(-1), /pr-1 already holds 8 slots/);
  }
  assert.ok(other.deps.core.exported.JUNIOR_EVAL_EGRESS_URL);
  assert.equal(
    cloudflare.state.tunnels.filter((tunnel) => tunnel.name.endsWith("--pr-1"))
      .length,
    8,
  );
});

test("falls back to a Quick Tunnel when the slot does not answer", async (t) => {
  const cloudflare = fakeCloudflare({ routes: false });
  const { deps, stopped, statePath } = await job(t, cloudflare);

  await acquireEvalTunnel(deps);

  assert.deepEqual(deps.core.exported, {});
  assert.match(deps.core.warnings[0], /did not answer \(HTTP 530\)/);
  assert.equal(stopped.length, 1);
  assert.deepEqual(cloudflare.state.tunnels, []);
  await assert.rejects(readFile(statePath), { code: "ENOENT" });
});

test("creates the records of every slot on first use", async (t) => {
  const cloudflare = fakeCloudflare({ records: false });
  const jobs = await Promise.all([1, 2, 3].map(() => job(t, cloudflare)));

  await Promise.all(jobs.map(({ deps }) => acquireEvalTunnel(deps)));

  assert.equal(cloudflare.state.records.length, SLOTS);
  assert.deepEqual(cloudflare.state.tunnels, []);
  for (const { deps } of jobs) {
    assert.deepEqual(deps.core.exported, {});
    assert.match(deps.core.warnings[0], /the slot records are new/);
  }
});

test("falls back to a Quick Tunnel when the slot variables are invalid", async (t) => {
  const cloudflare = fakeCloudflare();
  const { deps } = await job(t, cloudflare);
  deps.env.CLOUDFLARE_TUNNEL_SLOT_PREFIX = "bad prefix";

  await acquireEvalTunnel(deps);

  assert.deepEqual(cloudflare.state.calls, []);
  assert.deepEqual(deps.core.exported, {});
  assert.match(
    deps.core.warnings[0],
    /CLOUDFLARE_TUNNEL_SLOT_PREFIX must match/,
  );
});

test("does nothing without Cloudflare credentials", async (t) => {
  const cloudflare = fakeCloudflare();
  const { deps } = await job(t, cloudflare);
  delete deps.env.CLOUDFLARE_API_TOKEN;

  await acquireEvalTunnel(deps);
  await releaseEvalTunnel(deps);

  assert.deepEqual(cloudflare.state.calls, []);
  assert.deepEqual(deps.core.exported, {});
});

test("release deletes only the slot tunnel that the state names", async (t) => {
  const cloudflare = fakeCloudflare();
  const other = cloudflare.addTunnel("production-tunnel");
  const { deps, statePath } = await job(t, cloudflare);
  await writeFile(
    statePath,
    JSON.stringify({
      slot: 3,
      host: "junior-eval-slot-3",
      name: "junior-eval-slot-3--pr-1",
      id: other.id,
    }),
  );

  await releaseEvalTunnel(deps);

  assert.deepEqual(cloudflare.state.tunnels, [other]);
  assert.match(deps.core.warnings[0], /is not junior-eval-slot-3--pr-1/);
});
