import { readFile } from "node:fs/promises";
import path from "node:path";
import type { McpGateway } from "@sentry/junior-mcp-gateway";
import type { AppContext } from "@/app/context-types";
import { discoverSkills } from "@/chat/skills";
import type { SkillMetadata } from "@/chat/skill-types";

const NO_SUCH_FILE = new Set(["EISDIR", "ENOENT", "ENOTDIR"]);

async function readSkillFile(
  { skillPath }: SkillMetadata,
  file: string,
): Promise<string | undefined> {
  const root = path.resolve(skillPath) + path.sep;
  const target = path.resolve(root, file);
  if (!target.startsWith(root)) return undefined;
  try {
    return await readFile(target, "utf8");
  } catch (error) {
    if (
      error instanceof Error &&
      "code" in error &&
      NO_SUCH_FILE.has(String(error.code))
    ) {
      return undefined;
    }
    throw error;
  }
}

export function gatewaySkills(
  app: Pick<AppContext, "catalog" | "config" | "paths" | "skillDiscovery">,
): McpGateway["skills"] {
  const list = async () =>
    (await discoverSkills(app)).filter(
      (skill) => skill.mcpGateway && !skill.disableModelInvocation,
    );
  return {
    list,
    async read(name, file = "SKILL.md") {
      const skill = (await list()).find((candidate) => candidate.name === name);
      return skill && (await readSkillFile(skill, file));
    },
  };
}
