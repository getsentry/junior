import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tsc = path.join(root, "node_modules/.bin/tsc");
const BASELINE_PATH = "scripts/typecheck-coverage-baseline.json";

const EXCLUDED = [
  "packages/junior-evals/fixtures/",
  "scripts/release-consumer/",
];

function readJson(file) {
  return JSON.parse(fs.readFileSync(path.join(root, file), "utf8"));
}

function runProjects() {
  const projects = new Set();
  const errors = [];
  const rootScript = readJson("package.json").scripts?.typecheck ?? "";
  const [first, ...rest] = rootScript.split(" && ");
  if (first !== "pnpm -r run typecheck") {
    errors.push(`Unknown root typecheck script: ${rootScript}`);
  }
  for (const command of rest) {
    const project = /^tsc --noEmit -p (\S+)$/.exec(command)?.[1];
    if (project) projects.add(project);
    else errors.push(`Unknown root typecheck command: ${command}`);
  }
  const directories = ["apps", "packages"].flatMap((group) =>
    fs.readdirSync(path.join(root, group)).map((name) => `${group}/${name}`),
  );
  for (const directory of directories) {
    const manifest = `${directory}/package.json`;
    if (!fs.existsSync(path.join(root, manifest))) continue;
    const scripts = readJson(manifest).scripts ?? {};
    if (scripts.typecheck === "tsc --noEmit") {
      projects.add(directory);
    } else if (scripts.typecheck !== undefined) {
      errors.push(`Unknown typecheck script in ${manifest}`);
    } else if (scripts.check?.startsWith("astro check")) {
      projects.add(directory);
    }
  }
  return { projects, errors };
}

export function run({ files }) {
  const { projects, errors } = runProjects();
  const discovered = files
    .filter((file) => file.endsWith("tsconfig.json"))
    .filter((file) => !EXCLUDED.some((prefix) => file.startsWith(prefix)))
    .map((file) => path.dirname(file));
  for (const project of discovered) {
    if (!projects.has(project)) {
      errors.push(`No check runs this project: ${project}/tsconfig.json`);
    }
  }
  for (const project of projects) {
    if (!discovered.includes(project)) {
      errors.push(`A check runs a missing project: ${project}`);
    }
  }

  const checked = new Set();
  for (const project of projects) {
    if (!discovered.includes(project)) continue;
    const config = JSON.parse(
      execFileSync(tsc, ["--showConfig", "-p", project], {
        cwd: root,
        encoding: "utf8",
      }),
    );
    if (config.compilerOptions?.noCheck === true) {
      errors.push(`Project sets noCheck, so it checks nothing: ${project}`);
      continue;
    }
    for (const file of config.files ?? []) {
      checked.add(path.relative(root, path.resolve(root, project, file)));
    }
  }

  const baseline = new Set(readJson(BASELINE_PATH));
  const unchecked = files.filter(
    (file) =>
      /\.[cm]?tsx?$/.test(file) &&
      !file.endsWith(".d.ts") &&
      !checked.has(file) &&
      !EXCLUDED.some((prefix) => file.startsWith(prefix)),
  );
  for (const file of unchecked) {
    if (!baseline.delete(file)) {
      errors.push(`Not in a type-check project: ${file}`);
    }
  }
  for (const file of baseline) {
    errors.push(`Remove from ${BASELINE_PATH}, it is checked or gone: ${file}`);
  }

  return errors;
}
