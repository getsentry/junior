import { createWebSource } from "@sentry/junior-plugin-api";
import type { AppContext } from "@/app/context-types";
import type { SandboxWorkspace } from "@/chat/sandbox/workspace";
import { discoverSkills } from "@/chat/skills";
import type { SkillMetadata } from "@/chat/skill-types";
import {
  planToolExposure,
  type PlannedToolExposure,
} from "@/chat/tool-exposure";
import {
  capabilityPool,
  type CapabilityEntry,
} from "@/chat/tool-runtime/capability-pool";
import { searchCapabilities } from "@/chat/tool-runtime/catalog-search";
import { createTools } from "@/app/tool-support/create-tools";
import { createToolState } from "@/chat/tool-runtime/tool-state";
import { turnBehavior } from "@/threads/kind-behavior";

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
  return {
    entries: capabilityPool({
      skills,
      catalogTools: plan.catalogTools,
      mcpProviders: app.catalog.getMcpProviders().map(({ manifest }) => ({
        provider: manifest.name,
        description: manifest.description,
      })),
    }),
    skills,
    toolPlan: plan,
  };
}

export function createCapabilityRanker(
  entries: CapabilityEntry[],
): (query: string) => string[] {
  return (query) => {
    return searchCapabilities(entries, query, null).ranked;
  };
}
