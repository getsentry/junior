import type { SkillMetadata } from "@/chat/skill-types";
import { effectiveToolExposure } from "@/chat/tool-exposure";
import type { ManagedMcpToolDescriptor } from "@/chat/mcp/tool-manager";
import type { AnyToolDefinition } from "@/chat/tool-support/definition";

export type CapabilityKind = "skill" | "tool" | "mcp";

export interface CapabilityEntry {
  id: string;
  kind: CapabilityKind;
  name: string;
  definition: AnyToolDefinition;
}

const SKILL_SOURCE = {
  id: "skill",
  description: "Instructions for one kind of work.",
};

export interface McpProviderSummary {
  provider: string;
  description: string;
}

export function mcpSourceId(provider: string): string {
  return `mcp:${provider}`;
}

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
  source: NonNullable<AnyToolDefinition["source"]>,
): CapabilityEntry {
  return capabilityEntry(kind, name, {
    description,
    exposure: "deferred",
    identity: { id: name, name, plugin: kind },
    source,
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
  mcpProviders: McpProviderSummary[];
}): CapabilityEntry[] {
  return [
    ...skills
      .filter((skill) => !skill.disableModelInvocation)
      .map((skill) =>
        describedEntry("skill", skill.name, skill.description, SKILL_SOURCE),
      ),
    ...Object.entries(catalogTools)
      .filter(
        ([, definition]) => effectiveToolExposure(definition) !== "direct",
      )
      .map(([name, definition]) => capabilityEntry("tool", name, definition)),
    ...mcpProviders.map(({ provider, description }) =>
      describedEntry("mcp", provider, description, {
        id: mcpSourceId(provider),
        description,
      }),
    ),
  ];
}

export function mcpToolEntries(
  tools: ManagedMcpToolDescriptor[],
  providers: McpProviderSummary[],
): CapabilityEntry[] {
  const descriptions = new Map(
    providers.map(({ provider, description }) => [provider, description]),
  );
  return tools.map(({ name, rawName, provider, description, parameters }) =>
    capabilityEntry("tool", name, {
      description,
      exposure: "deferred",
      identity: { id: name, name: rawName, plugin: provider },
      source: {
        id: mcpSourceId(provider),
        description: descriptions.get(provider) ?? provider,
      },
      inputSchema: parameters,
    }),
  );
}
