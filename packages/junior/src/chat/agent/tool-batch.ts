import type { AgentTool } from "@earendil-works/pi-agent-core";

export interface ToolBatchStats {
  count: number;
  sequentialCount: number;
  sequentialCallCount: number;
  sequentialToolNames: Set<string>;
}

export function createToolBatchStats(): ToolBatchStats {
  return {
    count: 0,
    sequentialCount: 0,
    sequentialCallCount: 0,
    sequentialToolNames: new Set(),
  };
}

export function recordToolBatch(
  stats: ToolBatchStats,
  toolCalls: ReadonlyArray<{ name: string }>,
  tools: ReadonlyArray<Pick<AgentTool, "executionMode" | "name">>,
): void {
  const sequentialTools = toolCalls
    .map((call) => call.name)
    .filter(
      (name) =>
        tools.find((tool) => tool.name === name)?.executionMode ===
        "sequential",
    );
  stats.count += 1;
  if (sequentialTools.length === 0) {
    return;
  }
  stats.sequentialCount += 1;
  stats.sequentialCallCount += toolCalls.length;
  for (const name of sequentialTools) {
    stats.sequentialToolNames.add(name);
  }
}

export function toolBatchSpanAttributes(
  stats: ToolBatchStats,
): Record<string, unknown> {
  return {
    "app.tool_batch.count": stats.count,
    "app.tool_batch.sequential_count": stats.sequentialCount,
    "app.tool_batch.sequential_call_count": stats.sequentialCallCount,
    "app.tool_batch.sequential_tool_names": [...stats.sequentialToolNames]
      .sort()
      .join(","),
  };
}
