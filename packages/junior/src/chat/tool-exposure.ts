import type {
  AnyToolDefinition,
  ToolExposure,
} from "@/chat/tool-support/definition";

export interface PlannedToolExposure {
  catalogTools: Record<string, AnyToolDefinition>;
  directTools: Record<string, AnyToolDefinition>;
  scriptTools: Record<string, AnyToolDefinition>;
}

export interface ToolPlan extends PlannedToolExposure {
  toolGuidance: Array<{
    name: string;
    promptGuidelines: AnyToolDefinition["promptGuidelines"];
    promptSnippet: AnyToolDefinition["promptSnippet"];
  }>;
}

export function effectiveToolExposure(
  definition: AnyToolDefinition,
): ToolExposure {
  return definition.exposure ?? "direct";
}

const EXPOSURE_TABLES = {
  direct: ["directTools", "catalogTools", "scriptTools"],
  deferred: ["catalogTools", "scriptTools"],
  modelOnly: ["directTools"],
  codemode: ["scriptTools"],
  hidden: [],
} satisfies Record<ToolExposure, (keyof PlannedToolExposure)[]>;

export function planToolExposure(
  tools: Record<string, AnyToolDefinition>,
): PlannedToolExposure {
  const planned: PlannedToolExposure = {
    catalogTools: {},
    directTools: {},
    scriptTools: {},
  };

  for (const [name, definition] of Object.entries(tools)) {
    for (const table of EXPOSURE_TABLES[effectiveToolExposure(definition)]) {
      planned[table][name] = definition;
    }
  }

  return planned;
}
