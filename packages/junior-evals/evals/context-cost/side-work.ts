import {
  reply,
  webMessage,
  type HistoryItem,
  type HistoryToolCall,
} from "@junior-evals/fixture/inputs";

const LINES = 72;
const HOSTS = ["worker", "cache", "queue", "proxy"] as const;
const ROUTES = [
  "/v1/accounts/list",
  "/v1/invites/create",
  "/v1/search/suggest",
  "/v1/uploads/part",
  "/v1/sessions/refresh",
  "/healthz",
] as const;
const PACKAGES = [
  "body-reader",
  "cookie-jar",
  "date-format",
  "event-bus",
  "form-parser",
  "glob-match",
  "http-agent",
  "json-stream",
] as const;

export function mixed(seed: number): number {
  let value = Math.imul(seed ^ 0x9e3779b9, 0x85ebca6b) >>> 0;
  value = Math.imul(value ^ (value >>> 13), 0xc2b2ae35) >>> 0;
  return (value ^ (value >>> 16)) >>> 0;
}

function pick<T>(items: readonly T[], seed: number): T {
  return items[mixed(seed) % items.length]!;
}

export function bash(command: string, stdout: string): HistoryToolCall {
  return {
    name: "bash",
    arguments: { command },
    result: {
      exit_code: 0,
      stdout,
      stderr: "",
      timed_out: false,
    },
  };
}

export function turn(
  ask: string,
  answer: string,
  toolHistory: HistoryToolCall[] = [],
): HistoryItem[] {
  return [webMessage(ask), reply(answer, { toolHistory })];
}

function lines(line: (index: number) => string): string {
  return Array.from({ length: LINES }, (_, index) => line(index)).join("\n");
}

const SIDE_WORK: Array<(id: number) => HistoryItem[]> = [
  (id) => {
    const host = `${pick(HOSTS, id)}-${10 + (id % 80)}`;
    const use = 40 + (mixed(id) % 35);
    return turn(
      `Check the disks on ${host} too, please.`,
      `${host} is fine. The fullest volume is at ${use}%.`,
      [
        bash(
          `ssh ${host} df -h --output=source,size,used,pcent,target`,
          lines(
            (index) =>
              `/dev/disk/by-label/data-${String(index).padStart(3, "0")} size 200G used ${30 + (mixed(id * 97 + index) % 60)}G ${index === 11 ? use : 15 + (mixed(id * 89 + index) % 25)}% mounted on /srv/${host}/volume-${index}`,
          ),
        ),
      ],
    );
  },
  (id) => {
    const slow = 300 + (mixed(id) % 400);
    return turn(
      `What do the slow requests of gateway ${id} look like today?`,
      `Nothing unusual on gateway ${id}. The slowest request took ${slow} ms, and all of them returned 200.`,
      [
        bash(
          `grep -m ${LINES} slow /var/log/gateway-${id}/access.log`,
          lines(
            (index) =>
              `2026-03-02T${String(8 + (index % 12)).padStart(2, "0")}:${String((index * 7) % 60).padStart(2, "0")}:12Z gateway-${id} GET ${pick(ROUTES, id * 31 + index)} status 200 duration ${index === 40 ? slow : 90 + (mixed(id * 53 + index) % 200)}ms tenant ${1000 + (mixed(id * 71 + index) % 900)} region eu`,
          ),
        ),
      ],
    );
  },
  (id) => {
    return turn(
      `Did the nightly tests of the library shard ${id} pass?`,
      `Yes, all ${LINES} test files of shard ${id} passed.`,
      [
        bash(
          `cat /var/log/ci/library-shard-${id}.log`,
          lines(
            (index) =>
              `[shard ${id}] PASS tests/library/${pick(PACKAGES, id * 13 + index)}/case-${String(index + 1).padStart(3, "0")}.test.mjs ${3 + (mixed(id * 37 + index) % 20)} tests in ${120 + (mixed(id * 41 + index) % 900)} ms, retries 0`,
          ),
        ),
      ],
    );
  },
  (id) => {
    const name = pick(PACKAGES, id);
    return turn(
      `Which services in group ${id} still use ${name}?`,
      `Three services in group ${id} still depend on ${name}. None of them pins an old major version.`,
      [
        bash(
          `grep -rn '"dependencies"' -A 1 /srv/groups/${id}/*/package.json`,
          lines(
            (index) =>
              `/srv/groups/${id}/service-${String(index).padStart(2, "0")}/package.json:${10 + (index % 9)}: "${index % 24 === 5 ? name : pick(PACKAGES, id * 17 + index)}": "^${1 + (mixed(id + index) % 6)}.${mixed(id * 3 + index) % 20}.${mixed(id * 5 + index) % 10}" resolved from registry`,
          ),
        ),
      ],
    );
  },
];

function itemChars(items: readonly HistoryItem[]): number {
  return items.reduce(
    (total, item) =>
      total +
      item.text.length +
      (item.kind === "reply"
        ? JSON.stringify(item.toolHistory ?? []).length
        : 0),
    0,
  );
}

export function withSideWork(
  work: readonly HistoryItem[][],
  options: { chars: number; firstId: number; workLast?: boolean },
): HistoryItem[] {
  const side: HistoryItem[][] = [];
  let chars = itemChars(work.flat());
  for (let id = options.firstId; chars < options.chars; id += 1) {
    const items = SIDE_WORK[id % SIDE_WORK.length]!(id);
    side.push(items);
    chars += itemChars(items);
  }
  if (options.workLast) {
    return [...side.slice(0, -1), ...work, ...side.slice(-1)].flat();
  }
  const perWork = Math.ceil(side.length / Math.max(work.length, 1));
  return [
    ...work.flatMap((items, index) => [
      items,
      ...side.slice(index * perWork, (index + 1) * perWork),
    ]),
    ...(work.length === 0 ? side : []),
  ].flat();
}
