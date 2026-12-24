import type { SkillMetadata } from "@/chat/skill-types";
import { effectiveToolExposure } from "@/chat/tool-exposure";
import type { AnyToolDefinition } from "@/chat/tool-support/definition";

export type CapabilityKind = "skill" | "tool" | "mcp";

export interface CapabilityEntry {
  id: string;
  kind: CapabilityKind;
  name: string;
  definition: AnyToolDefinition;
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
): CapabilityEntry {
  return capabilityEntry(kind, name, {
    description,
    exposure: "deferred",
    identity: { id: name, name, plugin: kind },
    source: { id: kind, description: SOURCE_DESCRIPTIONS[kind] },
    inputSchema: { type: "object", properties: {} },
  });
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
      .map((skill) => describedEntry("skill", skill.name, skill.description)),
    ...Object.entries(catalogTools)
      .filter(
        ([, definition]) => effectiveToolExposure(definition) !== "direct",
      )
      .map(([name, definition]) => capabilityEntry("tool", name, definition)),
    ...mcpProviders.map(({ provider, description }) =>
      describedEntry("mcp", provider, description),
    ),
  ];
}
