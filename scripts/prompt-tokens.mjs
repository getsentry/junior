import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const EXAMPLE_ROOT = path.join(REPO_ROOT, "apps", "example");
const JUNIOR_ROOT = path.join(REPO_ROOT, "packages", "junior");
const STATS_VERSION = 1;
const BASELINE_FILE = "scripts/prompt-tokens-baseline.json";
const UPDATE_COMMAND = "pnpm prompt-tokens --update";
const BUDGET_SLACK_TOKENS = 250;
const LOCAL_DATABASE_URL = "postgresql://junior:junior@127.0.0.1:54322/junior";
const MEASURE_ENCRYPTION_KEYS =
  "measure:Wywm9DZHe0QkHOXon30I5fklwG0gdqLAzMViptFlvtI";

const GROUP_LABELS = {
  rules: "Core rules",
  personality: "Personality (`SOUL.md`)",
  world: "World (`WORLD.md`)",
  plugins: "Plugin guidance",
  "available-skills": "Skills list",
  "active-mcp-catalogs": "Active MCP catalogs",
  "tool-guidance": "Tool guidance",
  workspaces: "Workspaces",
  "script-tools": "Code Mode script tools",
  tools: "Tool definitions",
};
const MAX_CHANGED_ROWS = 15;

const number = new Intl.NumberFormat("en-US");

function sum(items) {
  return items.reduce((total, item) => total + item.tokens, 0);
}

function signed(value) {
  return value > 0 ? `+${number.format(value)}` : number.format(value);
}

function change(value) {
  return value === 0 ? "" : signed(value);
}

function percent(part, whole) {
  return whole === 0 ? "0%" : `${((part / whole) * 100).toFixed(1)}%`;
}

export function assertPromptTokenStats(stats) {
  const lists = ["sections", "tools", "skills"];
  if (
    stats?.version !== STATS_VERSION ||
    typeof stats.model !== "string" ||
    !lists.every(
      (list) =>
        Array.isArray(stats[list]) &&
        stats[list].every(
          (item) =>
            typeof item.name === "string" && Number.isInteger(item.tokens),
        ),
    )
  ) {
    throw new Error(`Not prompt token stats version ${STATS_VERSION}`);
  }
  return stats;
}

export function promptTokenParts(stats) {
  const tokens = {};
  for (const section of stats.sections) {
    tokens[section.group] = (tokens[section.group] ?? 0) + section.tokens;
  }
  tokens.tools = sum(stats.tools);
  return tokens;
}

function parts(stats) {
  return Object.entries(promptTokenParts(stats)).map(([part, tokens]) => ({
    name: GROUP_LABELS[part] ?? part,
    tokens,
  }));
}

export function promptTokenTotal(stats) {
  return sum(stats.sections) + sum(stats.tools);
}

function byName(items) {
  return new Map(items.map((item) => [item.name, item.tokens]));
}

function changedItems(kind, items, baseItems) {
  const current = byName(items);
  const base = byName(baseItems);
  const names = new Set([...current.keys(), ...base.keys()]);
  return [...names].flatMap((name) => {
    const tokens = current.get(name);
    const before = base.get(name);
    const delta = (tokens ?? 0) - (before ?? 0);
    if (delta === 0) return [];
    const note =
      before === undefined
        ? " (new)"
        : tokens === undefined
          ? " (removed)"
          : "";
    return [{ label: `${kind} \`${name}\`${note}`, tokens, delta }];
  });
}

function table(headers, rows) {
  const align = headers.map((_, index) => (index === 0 ? "---" : "---:"));
  return [headers, align, ...rows]
    .map((cells) => `| ${cells.join(" | ")} |`)
    .join("\n");
}

function itemTable(heading, items, baseItems, total) {
  const base = baseItems ? byName(baseItems) : undefined;
  const headers = [heading, "Tokens", "Share", ...(base ? ["Change"] : [])];
  const rows = items.map((item) => [
    `\`${item.name}\``,
    number.format(item.tokens),
    percent(item.tokens, total),
    ...(base ? [change(item.tokens - (base.get(item.name) ?? 0))] : []),
  ]);
  return table(headers, rows);
}

function details(summary, body) {
  return `<details>\n<summary>${summary}</summary>\n\n${body}\n\n</details>`;
}

export function promptTokensTitle(stats, base, baseLabel = "base") {
  const total = promptTokenTotal(stats);
  const title = `${number.format(total)} tokens`;
  if (!base) return title;
  return `${title} (${signed(total - promptTokenTotal(base))} vs ${baseLabel})`;
}

export function renderPromptTokensReport(stats, base, baseLabel = "base") {
  const total = promptTokenTotal(stats);
  const lines = [`## Always-on prompt: ${number.format(total)} tokens`, ""];
  if (base) {
    const delta = total - promptTokenTotal(base);
    lines.push(
      `${signed(delta)} tokens (${percent(delta, promptTokenTotal(base))}) vs ${baseLabel}.`,
      "",
    );
  }
  lines.push(
    `The system prompt and tool definitions of the first model request of a local Turn of the example app (\`${stats.model}\`). Tokens are estimated from characters.`,
    "",
  );

  const baseParts = base ? byName(parts(base)) : undefined;
  const partRows = parts(stats).map((part) => [
    part.name,
    number.format(part.tokens),
    percent(part.tokens, total),
    ...(baseParts
      ? [change(part.tokens - (baseParts.get(part.name) ?? 0))]
      : []),
  ]);
  partRows.push([
    "**Total**",
    `**${number.format(total)}**`,
    "100%",
    ...(base ? [`**${signed(total - promptTokenTotal(base))}**`] : []),
  ]);
  lines.push(
    table(["Part", "Tokens", "Share", ...(base ? ["Change"] : [])], partRows),
    "",
  );

  if (base) {
    const changed = [
      ...changedItems("section", stats.sections, base.sections),
      ...changedItems("tool", stats.tools, base.tools),
      ...changedItems("skill", stats.skills, base.skills),
    ].sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
    if (changed.length > 0) {
      lines.push(
        "**Changed**",
        "",
        table(
          ["Item", "Tokens", "Change"],
          changed
            .slice(0, MAX_CHANGED_ROWS)
            .map((item) => [
              item.label,
              item.tokens === undefined ? "-" : number.format(item.tokens),
              signed(item.delta),
            ]),
        ),
        "",
      );
      if (changed.length > MAX_CHANGED_ROWS) {
        lines.push(`${changed.length - MAX_CHANGED_ROWS} more changed.`, "");
      }
    }
  }

  lines.push(
    details(
      `System prompt sections (${stats.sections.length})`,
      itemTable("Section", stats.sections, base?.sections, total),
    ),
    "",
    details(
      `Tools (${stats.tools.length})`,
      itemTable("Tool", stats.tools, base?.tools, total),
    ),
    "",
    details(
      `Skills (${stats.skills.length})`,
      itemTable("Skill", stats.skills, base?.skills, total),
    ),
    "",
    `The Turn context adds ${number.format(stats.turnContext.tokens)} tokens to each request. It is not in the total.`,
  );
  return `${lines.join("\n")}\n`;
}

export function checkPromptTokenBudget(stats, baseline) {
  const measured = promptTokenParts(stats);
  const total = promptTokenTotal(stats);
  const budget = Object.values(baseline).reduce((a, b) => a + b, 0);
  const delta = total - budget;
  if (Math.abs(delta) <= BUDGET_SLACK_TOKENS) return [];
  const names = new Set([...Object.keys(baseline), ...Object.keys(measured)]);
  const changed = [...names].flatMap((part) => {
    const before = baseline[part] ?? 0;
    const after = measured[part] ?? 0;
    if (before === after) return [];
    return [
      `  ${GROUP_LABELS[part] ?? part}: ${number.format(before)} -> ${number.format(after)} (${signed(after - before)})`,
    ];
  });
  const headline = `The always-on prompt is ${number.format(total)} tokens, ${number.format(Math.abs(delta))} ${delta > 0 ? "over" : "under"} the ${number.format(budget)}-token budget in ${BASELINE_FILE} (slack ${BUDGET_SLACK_TOKENS}).`;
  const fix =
    delta > 0
      ? `Cut the growth. If the growth is intentional, run \`${UPDATE_COMMAND}\` and commit the baseline.`
      : `Run \`${UPDATE_COMMAND}\` and commit the baseline to keep the savings.`;
  return [headline, "Change by part:", ...changed, fix];
}

function readStats(file) {
  return assertPromptTokenStats(JSON.parse(fs.readFileSync(file, "utf8")));
}

function measure(outputPath) {
  const result = spawnSync(
    process.execPath,
    [
      "--import",
      "tsx",
      path.join(JUNIOR_ROOT, "scripts", "measure-prompt-tokens.ts"),
      outputPath,
    ],
    {
      cwd: EXAMPLE_ROOT,
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        AI_GATEWAY_API_KEY: "measure-prompt-tokens",
        DATABASE_URL: process.env.DATABASE_URL ?? LOCAL_DATABASE_URL,
        JUNIOR_ENCRYPTION_KEYS: MEASURE_ENCRYPTION_KEYS,
        JUNIOR_SECRET: "measure-prompt-tokens",
        JUNIOR_STATE_ADAPTER: "memory",
        NODE_ENV: "development",
        TSX_TSCONFIG_PATH: path.join(JUNIOR_ROOT, "tsconfig.json"),
        JITI_TRY_NATIVE: "true",
      },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) {
    process.stderr.write(result.stdout + result.stderr);
    throw new Error(`The measurement Turn failed (exit ${result.status})`);
  }
  return readStats(outputPath);
}

function main() {
  const { values } = parseArgs({
    options: {
      base: { type: "string" },
      check: { type: "boolean" },
      out: { type: "string" },
      update: { type: "boolean" },
    },
  });
  const outputPath =
    values.out ??
    path.join(
      fs.mkdtempSync(path.join(os.tmpdir(), "prompt-tokens-")),
      "stats.json",
    );
  const stats = measure(path.resolve(outputPath));
  if (values.update) {
    fs.writeFileSync(
      path.join(REPO_ROOT, BASELINE_FILE),
      `${JSON.stringify(promptTokenParts(stats), null, 2)}\n`,
    );
    process.stdout.write(
      `Wrote a ${number.format(promptTokenTotal(stats))}-token budget to ${BASELINE_FILE}.\n`,
    );
    return;
  }
  const base = values.base ? readStats(values.base) : undefined;
  process.stdout.write(renderPromptTokensReport(stats, base, values.base));
  if (!values.check) return;
  const errors = checkPromptTokenBudget(
    stats,
    JSON.parse(fs.readFileSync(path.join(REPO_ROOT, BASELINE_FILE), "utf8")),
  );
  if (errors.length === 0) return;
  process.stderr.write(`\n${errors.join("\n")}\n`);
  process.exitCode = 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main();
}
