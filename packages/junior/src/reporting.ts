import type { AppContext } from "@/app/context-types";
import { readFileSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import {
  pluginOperationalReportFeedSchema,
  pluginsSchema,
  runtimeInfoReportSchema,
  skillDetailReportSchema,
  skillReportsSchema,
} from "./reporting-schema";
import type {
  PluginOperationalReportFeed,
  Plugin,
  RuntimeInfoReport,
  SkillDetailReport,
  SkillReport,
} from "./reporting-schema";

export {
  healthReportSchema,
  pluginOperationalReportFeedSchema,
  pluginOperationalReportSchema,
  pluginPackageContentItemReportSchema,
  pluginPackageContentReportSchema,
  pluginSchema,
  pluginsSchema,
  runtimeInfoReportSchema,
  skillReportSchema,
  skillReportsSchema,
} from "./reporting-schema";
export { readHealthReport } from "./handlers/health";
export type {
  HealthReport,
  PluginOperationalReport,
  PluginOperationalReportFeed,
  PluginPackageContentItemReport,
  PluginPackageContentReport,
  Plugin,
  Plugins,
  RuntimeInfoReport,
  SkillReport,
  SkillReports,
} from "./reporting-schema";

function readDescriptionText(home: string): string | undefined {
  try {
    const raw = readFileSync(path.join(home, "DESCRIPTION.md"), "utf8").trim();
    return raw || undefined;
  } catch {
    return undefined;
  }
}

/** Read discovered skills for runtime diagnostics and the Automation editor. */
export async function readSkillReports(
  app: Pick<AppContext, "catalog" | "config" | "paths" | "skillDiscovery">,
): Promise<SkillReport[]> {
  const { discoverSkills } = await import("@/chat/skills");
  const skills = await discoverSkills(app);
  return skillReportsSchema.parse(
    skills.map((skill) => ({
      name: skill.name,
      description: skill.description,
      pluginProvider: skill.pluginProvider,
      disableModelInvocation: skill.disableModelInvocation,
    })),
  );
}

/**
 * Read one discovered skill with the body its author wrote, so people can see
 * what the skill tells Junior. Returns null when no skill has that name.
 */
export async function readSkillDetailReport(
  app: Pick<AppContext, "catalog" | "config" | "paths" | "skillDiscovery">,
  name: string,
): Promise<SkillDetailReport | null> {
  const { discoverSkills, findSkillByName, parseSkillFile } =
    await import("@/chat/skills");
  const skill = findSkillByName(name, await discoverSkills(app));
  if (!skill) return null;
  const raw = await fs.readFile(path.join(skill.skillPath, "SKILL.md"), "utf8");
  const parsed = parseSkillFile(raw, skill.name);
  if (!parsed.ok) {
    throw new Error(`Invalid skill file for ${skill.name}: ${parsed.error}`);
  }
  return skillDetailReportSchema.parse({
    name: skill.name,
    description: skill.description,
    pluginProvider: skill.pluginProvider,
    disableModelInvocation: skill.disableModelInvocation,
    body: parsed.skill.body,
  });
}

/** Read safe configured plugin metadata for authenticated runtime diagnostics. */
export async function readPlugins(
  app: Pick<AppContext, "catalog">,
): Promise<Plugin[]> {
  return pluginsSchema.parse(
    app.catalog.getProviders().map((plugin) => ({
      configKeys: plugin.manifest.configKeys ?? [],
      description: plugin.manifest.description,
      displayName: plugin.manifest.displayName,
      name: plugin.manifest.name,
    })),
  );
}

/** Read authenticated runtime discovery data. */
export async function readRuntimeInfoReport(
  app: Pick<AppContext, "catalog" | "config" | "paths" | "skillDiscovery">,
): Promise<RuntimeInfoReport> {
  const [plugins, skills] = await Promise.all([
    readPlugins(app),
    readSkillReports(app),
  ]);

  return runtimeInfoReportSchema.parse({
    cwd: app.paths.cwd,
    homeDir: app.paths.home,
    descriptionText: readDescriptionText(app.paths.home),
    providers: plugins.map((plugin) => plugin.name),
    skills,
    packagedContent: app.catalog.getPackageContent(),
  });
}

/** Read sanitized operational summaries contributed by plugins. */
export async function readPluginOperationalReportFeed(
  app: Pick<
    AppContext,
    "config" | "plugins" | "slackUsers" | "sql" | "state" | "stores"
  >,
): Promise<PluginOperationalReportFeed> {
  const nowMs = Date.now();
  const { getPluginOperationalReports } =
    await import("@/chat/plugins/hooks/reports");
  return pluginOperationalReportFeedSchema.parse({
    source: "plugins",
    generatedAt: new Date(nowMs).toISOString(),
    reports: await getPluginOperationalReports(app, nowMs),
  });
}
