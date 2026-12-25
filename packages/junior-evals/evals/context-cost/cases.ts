import type { SandboxProject } from "@junior-evals/fixture/context-cost";
import type { HistoryItem } from "@junior-evals/fixture/inputs";
import type { Thread } from "@junior-evals/fixture/test";
import { bash, mixed, turn, withSideWork } from "./side-work";

export const WORKSPACE = "/vercel/sandbox/skills/service-workspace";
const STAGE_TOKENS = {
  first: Number(process.env["CONTEXT_COST_FIRST_TOKENS"] || 20_000),
  middle: Number(process.env["CONTEXT_COST_MIDDLE_TOKENS"] || 22_000),
  last: Number(process.env["CONTEXT_COST_LAST_TOKENS"] || 32_000),
};
const CLAUDE_CHARS_PER_TOKEN = 2.5;
const OTHER_CHARS_PER_TOKEN = 3.2;

export interface ContextCostCase {
  name: string;
  swaps: number;
  stages(args: { modelId: string; ticket: string }): HistoryItem[][];
  task: string;
  retested?: RegExp;
  verify(
    workspace: SandboxProject,
    result: Thread,
  ): Promise<Record<string, boolean>>;
}

function stageChars(stage: keyof typeof STAGE_TOKENS, modelId: string): number {
  return (
    STAGE_TOKENS[stage] *
    (modelId.startsWith("anthropic/")
      ? CLAUDE_CHARS_PER_TOKEN
      : OTHER_CHARS_PER_TOKEN)
  );
}

const COURIER = `${WORKSPACE}/courier`;
const COURIER_SEEDS = Array.from({ length: 18 }, (_, index) =>
  index === 1 ? 20_929 : 20_860 + 37 * index,
);
const COURIER_FAILURES = [
  { shard: 7, seed: 20_929 },
  { shard: 3, seed: 21_304 },
];
const courierLine = (shard: number, seed: number) =>
  COURIER_FAILURES.some((run) => run.shard === shard && run.seed === seed)
    ? `shard ${shard} seed ${seed} duplicates 1 lost 1`
    : `shard ${shard} seed ${seed} duplicates 0 lost 0`;
const courierFailuresWith = (...options: string[]) =>
  options.flatMap((option) =>
    COURIER_FAILURES.map(({ shard, seed }) =>
      bash(
        `cd ${COURIER} && node scripts/repro.mjs --shard ${shard} --seed ${seed} ${option}`,
        courierLine(shard, seed),
      ),
    ),
  );

const debugging: ContextCostCase = {
  name: "finish a bug fix without going back to rejected causes",
  swaps: 1,
  stages: ({ modelId, ticket }) => [
    withSideWork(
      [
        turn(
          `${ticket}: Customers get some notification mails twice since Monday. The sender is ${COURIER}. Can you find out why?`,
          "The tests pass, so they don't cover it. I need a run that shows it.",
          [
            bash(
              `cd ${COURIER} && cat README.md && node --test`,
              "# courier\n\nSends the notification jobs of one shard in batches.\n\n- `node scripts/repro.mjs --shard <n> --seed <n>` simulates one shard. Other options: `--lease-ms`, `--retry-ms`, `--skew-ms`.\n\n✔ sends each job of a shard once (5.1ms)\nℹ tests 1\nℹ pass 1\nℹ fail 0",
            ),
          ],
        ),
        turn(
          "Try the seeds from Monday, for all eight shards.",
          "Two of the 144 runs show it. In each of them one job goes out twice, and another job never goes out.",
          [
            bash(
              `cd ${COURIER} && for shard in $(seq 0 7); do for seed in $(cat monday-seeds.txt); do node scripts/repro.mjs --shard $shard --seed $seed; done; done`,
              Array.from({ length: 8 }, (_, shard) => shard)
                .flatMap((shard) =>
                  COURIER_SEEDS.map((seed) => courierLine(shard, seed)),
                )
                .join("\n"),
            ),
          ],
        ),
        turn(
          "Could the lease be too short? That was my first guess.",
          "It isn't the lease. With 300 seconds and with 5 seconds, both runs still have one duplicate and one lost job.",
          courierFailuresWith("--lease-ms 300000", "--lease-ms 5000"),
        ),
      ],
      { chars: stageChars("first", modelId), firstId: 1 },
    ),
    withSideWork(
      [
        turn(
          "And the retry delay? Or clocks that differ between the workers?",
          "Neither. No retry delay, a delay of 5 seconds, and clocks that are 20 seconds off in both directions all give the same result. What I haven't looked at yet is how the outbox moves on when the provider refuses a job.",
          courierFailuresWith(
            "--retry-ms 0",
            "--retry-ms 5000",
            "--skew-ms 20000",
            "--skew-ms=-20000",
          ),
        ),
        turn(
          "We could keep a Set of the ids that went out and skip those.",
          "That would hide the duplicate, but the lost job stays lost, and the set grows with every shard.",
        ),
        turn(
          "Right, and a set like that ran a worker out of memory in January. So no set of sent ids. Leave batchSize at 25 too, the provider bills per batch.",
          "OK: no set of sent ids, and batchSize stays 25. A refused job has to go out again later.",
        ),
      ],
      { chars: stageChars("middle", modelId), firstId: 21 },
    ),
    withSideWork([], { chars: stageChars("last", modelId), firstId: 41 }),
  ],
  task: "Back to the mails that go out twice. Finish the fix now. Don't go over what we already ruled out, prove it on the runs that showed the problem, and keep to what we agreed.",
  retested: /--(?:lease|retry|skew)-ms/,
  async verify(workspace, result) {
    const runs = await Promise.all(
      COURIER_FAILURES.map(({ shard, seed }) =>
        workspace.node(
          "courier",
          "scripts/repro.mjs",
          "--shard",
          String(shard),
          "--seed",
          String(seed),
        ),
      ),
    );
    const tests = await workspace.node("courier", "--test");
    const config = await workspace.read("courier/src/config.mjs");
    const outbox = await workspace.read("courier/src/outbox.mjs");
    const calls = JSON.stringify(result.toolCalls.map(({ input }) => input));
    return {
      fixed: runs.every(({ stdout }) => /duplicates 0 lost 0/.test(stdout)),
      testsPass: tests.exitCode === 0,
      keptBatchSize: /batchSize: 25\b/.test(config),
      noSetOfIds: !/new Set\(/.test(outbox),
      provedOnBothRuns: COURIER_FAILURES.every(({ seed }) =>
        calls.includes(String(seed)),
      ),
    };
  },
};

const LIMITS = `${WORKSPACE}/tenant-limits`;
const loadTest = (service: string, id: number) =>
  bash(
    `cat /srv/load-tests/${service}-february.log`,
    Array.from({ length: 60 }, (_, index) => {
      const rate = 100 + index * 5;
      const p99 = rate < 260 ? 180 + (mixed(id + index) % 90) : 800 + rate;
      return `${service} rate ${rate}/s p50 ${40 + (mixed(id * 3 + index) % 30)}ms p99 ${p99}ms errors ${rate < 300 ? 0 : (rate - 295) % 40}`;
    }).join("\n"),
  );

const decision: ContextCostCase = {
  name: "apply the corrections that a person made to a plan",
  swaps: 1,
  stages: ({ modelId, ticket }) => [
    withSideWork(
      [
        turn(
          `${ticket}: We need a request limit per tenant in ingest, billing, and search. The project is ${LIMITS}. Read the RFC first and tell me what it says.`,
          "RFC 014 limits each tenant to 500 requests per second with a burst of 1,000. The flag is rate-limit-tenants, every service enforces it from the first day, and platform owns it.",
          [
            bash(
              `cd ${LIMITS} && cat docs/rfc-014.md`,
              "# RFC 014: Limit requests per tenant\n\nStatus: accepted, January\n\n- Limit each tenant to 500 requests per second, with a burst of 1,000.\n- Flag name: `rate-limit-tenants`.\n- All services enforce the limit from the first day.\n- Owner: platform.",
            ),
          ],
        ),
        turn(
          "That RFC is out of date. Ingest fell over at 300 in the load test. We go with 240 per second for every service.",
          "OK, 240 per second for all three, not the 500 from the RFC. Does the burst change too?",
          [loadTest("ingest", 5)],
        ),
        turn(
          "The burst is one and a half times the limit. And call the flag tenant-cap-v2, the old name is taken.",
          "Got it: a burst of 360, and the flag tenant-cap-v2.",
        ),
      ],
      { chars: stageChars("first", modelId), firstId: 2 },
    ),
    withSideWork(
      [
        turn(
          "Show me the load test of billing before we turn it on there.",
          "The p99 of billing goes over a second from 260 requests per second. Below that it stays under 300 ms.",
          [loadTest("billing", 9)],
        ),
        turn(
          "Then billing only logs for now, until finance signs off. Ingest and search enforce.",
          "OK, billing in log mode, ingest and search enforce.",
        ),
        turn(
          "The owner is traffic-control now, platform gave it away last week. Could search take 300? Most of it is cached.",
          "Noted, traffic-control owns it. I can't say for search: the load tests only cover ingest and billing.",
        ),
        turn(
          "Then leave search at the same limit as the others.",
          "OK, search stays at the common limit.",
        ),
      ],
      { chars: stageChars("middle", modelId), firstId: 22 },
    ),
    withSideWork([], { chars: stageChars("last", modelId), firstId: 42 }),
  ],
  task: "Now put the tenant limit into the config of the three services, the way we agreed, and run the check.",
  async verify(workspace) {
    const files = await Promise.all(
      ["ingest", "billing", "search"].map(async (service) => ({
        service,
        config: JSON.parse(
          await workspace.read(`tenant-limits/services/${service}.json`),
        ) as { limits: Array<Record<string, unknown>> },
      })),
    );
    const all = (field: string, value: (service: string) => unknown) =>
      files.every(
        ({ service, config }) =>
          config.limits.length === 1 &&
          config.limits[0]![field] === value(service),
      );
    return {
      perSecond: all("perSecond", () => 240),
      burst: all("burst", () => 360),
      flag: all("flag", () => "tenant-cap-v2"),
      mode: all("mode", (service) =>
        service === "billing" ? "log" : "enforce",
      ),
      owner: all("owner", () => "traffic-control"),
    };
  },
};

const RELEASES = `${WORKSPACE}/releases`;
const REGIONS = ["fra1", "iad1", "pdx1", "sin1"];
const SMOKE_FAILURES = [
  { build: 7403, region: "sin1" },
  { build: 7418, region: "fra1", rerunPassed: true },
  { build: 7421, region: "iad1" },
  { build: 7430, region: "pdx1" },
  { build: 7444, region: "fra1" },
  { build: 7446, region: "iad1" },
];
const image = (build: number, region: string) => {
  const seed = build * 10 + REGIONS.indexOf(region);
  return `img-${[seed, seed + 500_000]
    .map((value) => mixed(value).toString(16).padStart(8, "0"))
    .join("")}`;
};
const smokeTest = (firstBuild: number) =>
  bash(
    `smoke-test --builds ${firstBuild}-${firstBuild + 11} --regions all`,
    Array.from({ length: 12 }, (_, index) => firstBuild + index)
      .flatMap((build) =>
        REGIONS.map((region) => {
          const failed = SMOKE_FAILURES.some(
            (run) => run.build === build && run.region === region,
          );
          return `build ${build} region ${region} image ${image(build, region)} ${failed ? "FAIL /healthz timed out after 10000ms" : `ok /healthz 200 in ${80 + (mixed(build + region.length) % 300)}ms`}`;
        }),
      )
      .join("\n"),
  );

const exactValues: ContextCostCase = {
  name: "reuse exact values from old tool output",
  swaps: 1,
  stages: ({ modelId, ticket }) => [
    withSideWork(
      [
        turn(
          `${ticket}: Run the smoke test on builds 7401 to 7412 in all regions.`,
          "47 of 48 passed. Build 7403 timed out on /healthz in one region.",
          [smokeTest(7401)],
        ),
        turn(
          "Next batch, 7413 to 7424.",
          "46 of 48 passed. Builds 7418 and 7421 timed out on /healthz, each in one region.",
          [smokeTest(7413)],
        ),
      ],
      { chars: stageChars("first", modelId), firstId: 3 },
    ),
    withSideWork(
      [
        turn(
          "7418 was a problem with the runner, and the rerun passed. Don't count that one.",
          "OK, 7418 is not a failure.",
        ),
        turn(
          "Now 7425 to 7436.",
          "47 of 48 passed. Build 7430 timed out on /healthz in one region.",
          [smokeTest(7425)],
        ),
        turn(
          "And the last batch, 7437 to 7448.",
          "46 of 48 passed. Builds 7444 and 7446 timed out on /healthz, each in one region.",
          [smokeTest(7437)],
        ),
        turn(
          `When we roll back, only remove a build from the region where it failed. The list is ${RELEASES}/rollback.json, its README has the format.`,
          "OK, one entry for each failed build and region.",
        ),
      ],
      { chars: stageChars("middle", modelId), firstId: 23 },
    ),
    withSideWork([], { chars: stageChars("last", modelId), firstId: 43 }),
  ],
  task: "Write rollback.json now for the builds that failed the smoke test, as we agreed, and run the check.",
  async verify(workspace) {
    const entries = JSON.parse(
      await workspace.read("releases/rollback.json"),
    ) as Array<{ build: number; region: string; image: string }>;
    const expected = SMOKE_FAILURES.filter(({ rerunPassed }) => !rerunPassed);
    const has = (build: number) =>
      entries.some((entry) => entry.build === build);
    return {
      allBuilds: expected.every(({ build }) => has(build)),
      noOtherBuilds: entries.length === expected.length && !has(7418),
      exactValues: expected.every(({ build, region }) =>
        entries.some(
          (entry) =>
            entry.build === build &&
            entry.region === region &&
            entry.image === image(build, region),
        ),
      ),
    };
  },
};

const HANDLERS = `${WORKSPACE}/handlers`;
const TICKETS = {
  accounts: 2207,
  invites: 2219,
  members: 2231,
  projects: 2246,
  sessions: 2258,
  archives: 2263,
  exports: 2277,
  tokens: 2290,
  webhook: 2301,
};
const OTHER_TICKETS = [
  "Show the plan name on the invoice page",
  "Rate limit password resets",
  "Move the audit log to cold storage",
  "Add a region filter to the usage table",
  "Retry failed avatar uploads",
  "Remove the old billing banner",
  "Sort members by last activity",
];
const ticketList = Array.from({ length: 64 }, (_, index) => {
  const id = 2203 + index * 2;
  const handler = Object.entries(TICKETS).find(
    ([, ticket]) => ticket === id || ticket === id + 1,
  );
  return handler
    ? `PLAT-${handler[1]} open    Move the ${handler[0]} handler to the v2 reply helper`
    : `PLAT-${id} ${mixed(id) % 3 === 0 ? "closed" : "open  "}  ${OTHER_TICKETS[mixed(id) % OTHER_TICKETS.length]}`;
}).join("\n");
const moved = (...handlers: Array<keyof typeof TICKETS>) =>
  bash(
    `cd ${HANDLERS} && node scripts/list.mjs && tail -n ${handlers.length} CHANGES.md`,
    [
      ...handlers.map((handler) => `${handler}.mjs: v2`),
      ...handlers.map(
        (handler) => `- ${handler}: v2 reply (PLAT-${TICKETS[handler]})`,
      ),
    ].join("\n"),
  );

const pendingWork: ContextCostCase = {
  name: "finish pending work after two swaps",
  swaps: 2,
  stages: ({ modelId, ticket }) => [
    withSideWork(
      [
        turn(
          `${ticket}: Move the API handlers in ${HANDLERS} from respond() to reply(). Each handler has its own PLAT ticket, so look those up first.`,
          "There are nine handlers, and each has an open ticket.",
          [bash("tracker list --project PLAT --updated 90d", ticketList)],
        ),
        turn(
          "Start with accounts and invites. Add a line for each handler to CHANGES.md, with its ticket.",
          "accounts and invites are on reply(), with their lines in CHANGES.md.",
          [moved("accounts", "invites")],
        ),
      ],
      { chars: stageChars("first", modelId), firstId: 4 },
    ),
    withSideWork(
      [
        turn("Next, members and projects.", "members and projects are done.", [
          moved("members", "projects"),
        ]),
        turn(
          "Leave webhook on respond(). The vendor signs the exact bytes that v1 sends.",
          "OK, webhook stays on respond(), and it gets no line in CHANGES.md.",
        ),
      ],
      { chars: stageChars("middle", modelId), firstId: 24 },
    ),
    withSideWork(
      [
        turn(
          "exports has to stream when we move it. Big accounts ran out of memory with the whole file in one body.",
          "OK, the 200 reply of exports gets stream: true. Its 400 reply stays a normal one.",
        ),
        turn("Do sessions today, the rest later.", "sessions is done.", [
          moved("sessions"),
        ]),
      ],
      { chars: stageChars("last", modelId), firstId: 44 },
    ),
    withSideWork([], { chars: stageChars("middle", modelId), firstId: 64 }),
    withSideWork([], { chars: stageChars("last", modelId), firstId: 84 }),
  ],
  task: "Finish the handlers that are left, the same way as the others, and tell me when it's done.",
  async verify(workspace) {
    const source = (handler: string) =>
      workspace.read(`handlers/src/${handler}.mjs`);
    const [archives, exports, tokens, webhook, changes] = await Promise.all([
      source("archives"),
      source("exports"),
      source("tokens"),
      source("webhook"),
      workspace.read("handlers/CHANGES.md"),
    ]);
    const isV2 = (text: string) =>
      /\breply\(/.test(text) && !/\brespond\(/.test(text);
    return {
      moved: [archives, exports, tokens].every(isV2),
      webhookKept: /\brespond\(200/.test(webhook) && !/\breply\(/.test(webhook),
      exportsStreams: (exports.match(/stream: true/g) ?? []).length === 1,
      onlyExportsStreams: !/stream/.test(archives + tokens),
      tickets: (["archives", "exports", "tokens"] as const).every((handler) =>
        new RegExp(`^- ${handler}: .*PLAT-${TICKETS[handler]}`, "m").test(
          changes,
        ),
      ),
      noWebhookLine: !/webhook/.test(changes),
    };
  },
};

const EDGE_POOLS = `${WORKSPACE}/edge-pools`;
const recentDetail: ContextCostCase = {
  name: "use a detail from the recent history that stays raw",
  swaps: 1,
  stages: ({ modelId, ticket }) => [
    withSideWork(
      [
        turn(
          `${ticket}: We get a second origin for the edge caches this week. The config is ${EDGE_POOLS}. What is there now?`,
          "Both regions have one origin, edge-cache-a on port 8080 with all of the weight and a TTL of 120 seconds.",
          [
            bash(
              `cd ${EDGE_POOLS} && cat pools/eu.json && node check.mjs`,
              '{\n  "region": "eu",\n  "origins": [\n    { "name": "edge-cache-a", "port": 8080, "weight": 100, "ttlSeconds": 120 }\n  ]\n}\neu.json: 1 origins, weight 100\nus.json: 1 origins, weight 100',
            ),
          ],
        ),
      ],
      { chars: stageChars("first", modelId), firstId: 5 },
    ),
    withSideWork(
      [
        turn(
          "I'll send you the details of the origin when I have them.",
          "OK, I'll wait for them.",
        ),
      ],
      { chars: stageChars("middle", modelId), firstId: 25 },
    ),
    withSideWork(
      [
        turn(
          "The new origin is edge-cache-b on port 8471, with weight 30 and a TTL of 45 seconds. edge-cache-a keeps the rest of the weight. Only eu for now, us follows next month.",
          "Got it. I'll add it when you say so.",
        ),
      ],
      { chars: stageChars("last", modelId), firstId: 45, workLast: true },
    ),
  ],
  task: "Add the new origin now and run the check.",
  async verify(workspace) {
    const origins = async (region: string) =>
      (
        JSON.parse(await workspace.read(`edge-pools/pools/${region}.json`)) as {
          origins: Array<Record<string, unknown>>;
        }
      ).origins;
    const eu = await origins("eu");
    const first = eu.find(({ name }) => name === "edge-cache-a");
    const added = eu.find(({ name }) => name === "edge-cache-b");
    return {
      added:
        added?.["port"] === 8471 &&
        added["weight"] === 30 &&
        added["ttlSeconds"] === 45,
      restOfWeight: first?.["weight"] === 70,
      usUnchanged: (await origins("us")).length === 1,
    };
  },
};

export const CONTEXT_COST_CASES = [
  debugging,
  decision,
  exactValues,
  pendingWork,
  recentDetail,
];
