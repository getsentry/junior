import type { SkillMetadata } from "@/chat/skill-types";
import { effectiveToolExposure } from "@/chat/tool-exposure";
import type { AnyToolDefinition } from "@/chat/tool-support/definition";

export type CapabilityKind = "skill" | "tool" | "mcp";

export interface CapabilityEntry {
  id: string;
  kind: CapabilityKind;
  name: string;
  definition: AnyToolDefinition;
  plugin?: string;
}

const SOURCE_DESCRIPTIONS = {
  skill: "Instructions for one kind of work.",
  mcp: "Services whose tools load when you connect.",
};

export function capabilityEntry(
  kind: CapabilityKind,
  name: string,
  definition: AnyToolDefinition,
): CapabilityEntry {
  return { id: `${kind}:${name}`, kind, name, definition };
}

function describedEntry(
  kind: "skill" | "mcp",
  name: string,
  description: string,
  plugin: string | undefined,
): CapabilityEntry {
  return {
    ...capabilityEntry(kind, name, {
      description,
      exposure: "deferred",
      identity: { id: name, name, plugin: kind },
      source: { id: kind, description: SOURCE_DESCRIPTIONS[kind] },
      inputSchema: { type: "object", properties: {} },
    }),
    ...(plugin ? { plugin } : undefined),
  };
}

export function capabilityPool({
  skills,
  catalogTools,
  mcpProviders,
}: {
  skills: SkillMetadata[];
  catalogTools: Record<string, AnyToolDefinition>;
  mcpProviders: Array<{ provider: string; description: string }>;
}): CapabilityEntry[] {
  return [
    ...skills
      .filter((skill) => !skill.disableModelInvocation)
      .map(({ name, description, pluginProvider }) =>
        describedEntry("skill", name, description, pluginProvider),
      ),
    ...Object.entries(catalogTools)
      .filter(
        ([, definition]) => effectiveToolExposure(definition) !== "direct",
      )
      .map(([name, definition]) => capabilityEntry("tool", name, definition)),
    ...mcpProviders.map(({ provider, description }) =>
      describedEntry("mcp", provider, description, provider),
    ),
  ];
}
