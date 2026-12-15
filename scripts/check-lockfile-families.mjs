import fs from "node:fs";
import path from "node:path";
import { parseAllDocuments } from "yaml";

export function parseLockfile(text) {
  const lockfile = parseAllDocuments(text)
    .map((document) => document.toJS())
    .find((document) => document?.catalogs);
  if (!lockfile) {
    throw new Error("pnpm-lock.yaml has no document with a catalogs section.");
  }
  return lockfile;
}

function splitKey(key) {
  const at = key.indexOf("@", 1);
  return { name: key.slice(0, at), version: key.slice(at + 1) };
}

function baseKey(key) {
  return key.replace(/\(.*$/, "");
}

function compareVersions(a, b) {
  return a.localeCompare(b, "en", { numeric: true });
}

function scopeOf(name) {
  return name.startsWith("@") ? name.slice(0, name.indexOf("/") + 1) : null;
}

function lockstepFamilies(lockfile, paths) {
  const versionsByName = new Map();
  const links = new Map();
  const link = (from, to) =>
    links.set(from, new Set([...(links.get(from) ?? []), to]));
  for (const [key, snapshot] of Object.entries(lockfile.snapshots)) {
    if (!paths.has(baseKey(key))) continue;
    const { name, version } = splitKey(baseKey(key));
    versionsByName.set(
      name,
      new Set([...(versionsByName.get(name) ?? []), version]),
    );
    for (const [dependency, dependencyVersion] of Object.entries({
      ...snapshot.dependencies,
      ...snapshot.optionalDependencies,
    })) {
      if (
        baseKey(dependencyVersion) === version &&
        scopeOf(dependency) &&
        scopeOf(dependency) === scopeOf(name)
      ) {
        link(name, dependency);
        link(dependency, name);
      }
    }
  }
  const catalogEntries = Object.values(lockfile.catalogs).flatMap((catalog) =>
    Object.entries(catalog),
  );
  const catalogNames = catalogEntries.map(([name]) => name);
  const families = new Map();
  for (const start of catalogNames) {
    if (!links.has(start)) continue;
    const members = new Set([start]);
    for (const name of members) {
      for (const next of links.get(name)) members.add(next);
    }
    const sorted = [...members].sort();
    families.set(sorted.join(" "), {
      catalogNames: sorted.filter((name) => catalogNames.includes(name)),
      catalogVersions: new Set(
        catalogEntries
          .filter(([name]) => members.has(name))
          .map(([, entry]) => entry.version),
      ),
      members: sorted.map((name) => ({
        name,
        versions: [...versionsByName.get(name)].sort(compareVersions),
      })),
    });
  }
  return [...families.values()];
}

function snapshotKey(lockfile, name, version) {
  if (version.startsWith("link:")) return null;
  const direct = `${name}@${version}`;
  if (lockfile.snapshots[direct]) return direct;
  return lockfile.snapshots[version] ? version : null;
}

function importerPaths(lockfile) {
  const paths = new Map();
  for (const [importer, entry] of Object.entries(lockfile.importers)) {
    const queue = [];
    const seen = new Set();
    for (const field of [
      "dependencies",
      "devDependencies",
      "optionalDependencies",
    ]) {
      for (const [name, dependency] of Object.entries(entry[field] ?? {})) {
        const key = snapshotKey(lockfile, name, dependency.version);
        if (key && !seen.has(key)) {
          seen.add(key);
          queue.push({ key, chain: [baseKey(key)] });
        }
      }
    }
    for (const { key, chain } of queue) {
      const target = baseKey(key);
      const reached = paths.get(target) ?? new Map();
      if (!reached.has(importer)) reached.set(importer, chain);
      paths.set(target, reached);
      const snapshot = lockfile.snapshots[key];
      for (const [name, version] of Object.entries({
        ...snapshot.dependencies,
        ...snapshot.optionalDependencies,
      })) {
        const next = snapshotKey(lockfile, name, version);
        if (next && !seen.has(next)) {
          seen.add(next);
          queue.push({ key: next, chain: [...chain, baseKey(next)] });
        }
      }
    }
  }
  return paths;
}

export function checkLockfileFamilies(lockfile) {
  const paths = importerPaths(lockfile);
  return lockstepFamilies(lockfile, paths).flatMap((family) => {
    const versions = [
      ...new Set(family.members.flatMap((member) => member.versions)),
    ].sort(compareVersions);
    if (versions.length < 2) return [];
    return [
      `${scopeOf(family.members[0].name)}* lockstep family resolves to ${versions.join(", ")}. Each copy loads its own module state.`,
      ...versions.flatMap((version) => {
        const names = family.members
          .filter((member) => member.versions.includes(version))
          .map((member) => member.name);
        const shortest = new Map();
        for (const name of names) {
          for (const [importer, chain] of paths.get(`${name}@${version}`) ??
            []) {
            if ((shortest.get(importer)?.length ?? Infinity) > chain.length) {
              shortest.set(importer, chain);
            }
          }
        }
        return [
          `  ${version}${family.catalogVersions.has(version) ? " (catalog)" : ""}: ${names.join(", ")}`,
          ...[...shortest].map(
            ([importer, chain]) => `    ${importer} > ${chain.join(" > ")}`,
          ),
        ];
      }),
      `  Fix: pin one version in the pnpm-workspace.yaml catalog (or add an override for a stray copy), then run \`pnpm update -r ${family.catalogNames.join(" ")}\` or \`pnpm dedupe\`. Plain \`pnpm install\` does not re-resolve injected workspace copies.`,
    ];
  });
}

export function run({ root }) {
  return checkLockfileFamilies(
    parseLockfile(fs.readFileSync(path.join(root, "pnpm-lock.yaml"), "utf8")),
  );
}
