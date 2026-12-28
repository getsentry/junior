import { migrateSchema } from "@/threads/sql/migrations";
import {
  buildInboxItemHeads,
  emptyInboxItemHeads,
} from "@/inbox-items/subject-heads";
import { resolveAppPaths } from "@/chat/discovery";
import { createJiti } from "jiti";
import { loadAppPluginSet } from "@/plugin-module";
import { readMigrationDatabaseUrl } from "./upgrade/database-url";
import { migratePluginsToSql } from "./upgrade/migrations/plugin-sql";
import type {
  MigrationSummary,
  UpgradeContext,
  UpgradeIo,
} from "./upgrade/types";
import { type JuniorPluginSet } from "@/plugins";
import { loadConfig } from "@/config";
import type { Env } from "@/config/fields";
import type { JuniorSqlExecutor } from "@/db/db";
import { createJuniorSqlExecutor } from "@/db/executor";
import { isMissingVirtualModule } from "@/virtual-module";

const DEFAULT_IO: UpgradeIo = {
  info: console.log,
};
const localPluginLoader = createJiti(import.meta.url, { moduleCache: false });

export async function resolveUpgradePluginSet(): Promise<
  JuniorPluginSet | undefined
> {
  try {
    const mod: {
      pluginSet?: JuniorPluginSet | undefined;
    } = await import("#junior/config");
    return mod.pluginSet;
  } catch (error) {
    if (!isMissingVirtualModule(error, "#junior/config")) {
      throw error;
    }
  }

  return await loadAppPluginSet(process.cwd(), async (moduleRef) =>
    localPluginLoader.import<Record<string, unknown>>(moduleRef.importPath),
  );
}

function migrationCount(count: number): string {
  return `${count} ${count === 1 ? "migration" : "migrations"}`;
}

function formatOwnerSummary(owner: string, summary: MigrationSummary): string {
  if (summary.migrated === 0) {
    return `  ${owner}: up to date (${migrationCount(summary.scanned)})`;
  }
  return `  ${owner}: applied ${migrationCount(summary.migrated)} (${summary.scanned} total)`;
}

function pluginMigrationOwner(pluginName: string): string {
  const unscopedName = pluginName.split("/").at(-1) ?? pluginName;
  return unscopedName.startsWith("junior-")
    ? unscopedName
    : `junior-${unscopedName}`;
}

async function runDatabaseMigrations(
  context: UpgradeContext,
  io: UpgradeIo,
): Promise<void> {
  io.info("Checking database migrations...");
  await emptyInboxItemHeads(context.sqlExecutor);
  const core = await migrateSchema(context.sqlExecutor);
  io.info(formatOwnerSummary("junior", core));

  const plugins = await migratePluginsToSql(context, {
    onPluginMigration: (summary) => {
      io.info(
        formatOwnerSummary(pluginMigrationOwner(summary.pluginName), summary),
      );
    },
  });
  await buildInboxItemHeads(
    context.sqlExecutor,
    context.pluginSet?.registrations ?? [],
  );
  const migrated = core.migrated + plugins.migrated;
  const scanned = core.scanned + plugins.scanned;
  io.info(
    migrated === 0
      ? `Database is up to date (${migrationCount(scanned)}).`
      : `Applied ${migrationCount(migrated)} (${scanned} total).`,
  );
  await setJitThreshold(context.sqlExecutor, io);
}

const JIT_ABOVE_COST = 10_000_000;

async function readRoleSetting(
  sqlExecutor: JuniorSqlExecutor,
  name: string,
): Promise<string | undefined> {
  const [row] = await sqlExecutor.query<{ value: string | null }>(
    `
SELECT split_part(config, '=', 2) AS value
FROM pg_db_role_setting, unnest(setconfig) AS config
WHERE setdatabase = 0
  AND setrole = (SELECT oid FROM pg_roles WHERE rolname = current_user)
  AND config LIKE $1 || '=%'
`,
    [name],
  );
  return row?.value ?? undefined;
}

async function setJitThreshold(
  sqlExecutor: JuniorSqlExecutor,
  io: UpgradeIo,
): Promise<void> {
  const cost =
    (await readRoleSetting(sqlExecutor, "jit_above_cost")) ??
    (
      await sqlExecutor.query<{ cost: string }>(
        "SELECT current_setting('jit_above_cost') AS cost",
      )
    )[0]?.cost;
  if (Number(cost) === JIT_ABOVE_COST) return;
  await sqlExecutor.query(
    `ALTER ROLE CURRENT_USER SET jit_above_cost = ${JIT_ABOVE_COST}`,
  );
  io.info(`Set jit_above_cost to ${JIT_ABOVE_COST} for the app's role.`);
}

async function setStatementTimeout(
  sqlExecutor: JuniorSqlExecutor,
  io: UpgradeIo,
  timeoutMs: number | false,
): Promise<void> {
  const current = await readRoleSetting(sqlExecutor, "statement_timeout");
  if (timeoutMs === false) {
    if (current === undefined) return;
    await sqlExecutor.query("ALTER ROLE CURRENT_USER RESET statement_timeout");
    io.info("Reset statement_timeout for the app's role.");
    return;
  }
  if (current === String(timeoutMs)) return;
  await sqlExecutor.query(
    `ALTER ROLE CURRENT_USER SET statement_timeout = ${timeoutMs}`,
  );
  io.info(`Set statement_timeout to ${timeoutMs}ms for the app's role.`);
}

export async function runUpgrade(
  io: UpgradeIo = DEFAULT_IO,
  options: { env: Env; pluginSet?: JuniorPluginSet | null | undefined },
): Promise<void> {
  const { sql } = loadConfig({ env: options.env });
  const sqlExecutor: JuniorSqlExecutor = createJuniorSqlExecutor({
    connectionString: readMigrationDatabaseUrl(sql.databaseUrl),
    driver: sql.driver,
    migrationSession: true,
    onInfo: (message) => io.info(`    ${message}`),
  });
  try {
    const pluginSet =
      options.pluginSet === undefined
        ? await resolveUpgradePluginSet()
        : (options.pluginSet ?? undefined);
    await runDatabaseMigrations(
      {
        paths: resolveAppPaths(),
        pluginSet,
        sqlExecutor,
      },
      io,
    );
    await setStatementTimeout(sqlExecutor, io, sql.statementTimeoutMs);
  } finally {
    await sqlExecutor.close();
  }
}
