import type {
  AfterToolCallResult,
  AgentToolResult,
} from "@earendil-works/pi-agent-core";
import { makeStructuredToolOutput } from "@/chat/tool-support/structured-result";

export function projectTimedOutToolResult(
  result: AgentToolResult<unknown>,
): AfterToolCallResult | undefined {
  const details = result.details;
  if (
    !details ||
    typeof details !== "object" ||
    Array.isArray(details) ||
    !("aborted" in details) ||
    details.aborted !== true
  ) {
    return undefined;
  }
  const record = details as Record<string, unknown>;
  const target =
    typeof record["target"] === "string" && record["target"].length > 0
      ? record["target"]
      : undefined;
  const envelope = makeStructuredToolOutput({
    ...(target ? { target } : undefined),
    timed_out: true as const,
  });
  return {
    content: envelope.content,
    details: envelope.details,
    isError: false,
  };
}
