import { createWebSource } from "@sentry/junior-plugin-api";
import type { AppContext } from "@/app/context-types";
import type { SandboxWorkspace } from "@/chat/sandbox/workspace";
import { discoverSkills } from "@/chat/skills";
import type { SkillMetadata } from "@/chat/skill-types";
import {
  effectiveToolExposure,
  planToolExposure,
  type PlannedToolExposure,
} from "@/chat/tool-exposure";
import { searchCatalogTools } from "@/chat/tool-runtime/catalog-search";
import { createTools } from "@/app/tool-support/create-tools";
import { createToolState } from "@/chat/tool-runtime/tool-state";
import type { AnyToolDefinition } from "@/chat/tool-support/definition";
import { turnBehavior } from "@/threads/kind-behavior";

export type CapabilityKind = "skill" | "tool" | "mcp";

export interface CapabilityEntry {
  id: string;
  key: string;
  kind: CapabilityKind;
  definition: AnyToolDefinition;
}

export interface CapabilityPool {
  entries: CapabilityEntry[];
  skills: SkillMetadata[];
  toolPlan: PlannedToolExposure;
}

const POOL_THREAD_ID = "local:capability-pool";
const NO_TOOL_RUNS = "The capability pool never runs tools";

const unusedWorkspace: SandboxWorkspace = {
  async readFileToBuffer() {
    throw new Error(NO_TOOL_RUNS);
  },
  async runCommand() {
    throw new Error(NO_TOOL_RUNS);
  },
  async writeFiles() {
    throw new Error(NO_TOOL_RUNS);
  },
  async writeFileStream() {
    throw new Error(NO_TOOL_RUNS);
  },
};

export function capabilityEntry(
  kind: CapabilityKind,
  name: string,
  definition: AnyToolDefinition,
): CapabilityEntry {
  return {
    id: `${kind}:${name}`,
    key: kind === "mcp" ? `mcp__${name}` : name,
    kind,
    definition,
  };
}

function describedEntry(
  kind: "skill" | "mcp",
  name: string,
  description: string,
): CapabilityEntry {
  return capabilityEntry(kind, name, {
    description,
    exposure: "deferred",
    identity: { id: name, name, plugin: kind },
    source: { id: kind, description: kind },
    inputSchema: { type: "object", properties: {} },
  });
}

export async function buildCapabilityPool(
  app: AppContext,
): Promise<CapabilityPool> {
  const plan = planToolExposure(
    createTools(
      [],
      {},
      {
        app,
        turnTools: turnBehavior({
          kind: "thread",
          hasParent: false,
          personInput: true,
        }).tools,
        threadId: POOL_THREAD_ID,
        destination: { platform: "local", threadId: POOL_THREAD_ID },
        egress: {
          async fetch() {
            throw new Error(NO_TOOL_RUNS);
          },
        },
        source: createWebSource(POOL_THREAD_ID, "public"),
        workspace: unusedWorkspace,
      },
      { toolState: createToolState() },
    ),
  );
  const skills = (await discoverSkills(app)).filter(
    (skill) => !skill.disableModelInvocation,
  );
  const deferredTools = Object.entries(plan.catalogTools).filter(
    ([, definition]) => effectiveToolExposure(definition) !== "direct",
  );
  return {
    entries: [
      ...skills.map((skill) =>
        describedEntry("skill", skill.name, skill.description),
      ),
      ...deferredTools.map(([name, definition]) =>
        capabilityEntry("tool", name, definition),
      ),
      ...app.catalog
        .getMcpProviders()
        .map(({ manifest }) =>
          describedEntry("mcp", manifest.name, manifest.description),
        ),
    ],
    skills,
    toolPlan: plan,
  };
}

export function createCapabilityRanker(
  entries: CapabilityEntry[],
): (query: string) => string[] {
  const definitions = Object.fromEntries(
    entries.map((entry) => [entry.key, entry.definition]),
  );
  const idByKey = new Map(entries.map((entry) => [entry.key, entry.id]));
  return (query) => {
    const { matches, unclearCandidates } = searchCatalogTools(
      definitions,
      query,
      null,
    );
    const ranked = unclearCandidates.length > 0 ? unclearCandidates : matches;
    return ranked.flatMap((key) => idByKey.get(key) ?? []);
  };
}
