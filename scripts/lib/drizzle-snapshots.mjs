import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

function migrationFolders(directory) {
  return fs
    .readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

export async function latestSnapshots(root) {
  const snapshots = [];
  for (const packageName of fs
    .readdirSync(path.join(root, "packages"))
    .sort()) {
    const snapshotPath = path.join("packages", packageName, "migrations");
    const directory = path.join(root, snapshotPath);
    if (!fs.existsSync(directory)) continue;
    const files = {};
    for (const folder of migrationFolders(directory)) {
      const file = path.join(directory, folder, "snapshot.json");
      if (fs.existsSync(file)) {
        files[folder] = JSON.parse(fs.readFileSync(file, "utf8"));
      }
    }
    if (Object.keys(files).length === 0) continue;
    const require = createRequire(
      path.resolve(root, "packages", packageName, "package.json"),
    );
    const { reconstruct } = await import(
      require.resolve("drizzle-kit/api-postgres")
    );
    const { ddl } = await reconstruct(files);
    snapshots.push({ packageName, snapshotPath, snapshot: tablesOf(ddl) });
  }
  return snapshots;
}

function tablesOf(ddl) {
  const tables = {};
  for (const entity of ddl) {
    if (entity.entityType !== "tables" && entity.entityType !== "columns") {
      continue;
    }
    const tableName =
      entity.entityType === "tables" ? entity.name : entity.table;
    const key = `${entity.schema}.${tableName}`;
    tables[key] ??= { name: tableName, columns: {} };
    if (entity.entityType === "columns") {
      tables[key].columns[entity.name] = {
        name: entity.name,
        type: entity.type,
      };
    }
  }
  return { tables };
}
