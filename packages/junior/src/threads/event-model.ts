import type { ThreadEvent } from "@/threads/history";
import { hasAgentTurnUsage, extractGenAiUsageSummary } from "@/usage";
import type { ThreadReportEvent } from "./schema/thread";

type EventModel = ThreadReportEvent["model"];

/** Apply recorded model choices without carrying a previous turn's settings forward. */
export function threadEventModel(
  data: ThreadEvent["data"],
  current: EventModel,
): EventModel {
  if (data.type === "turn_started") return undefined;
  if (data.type === "assistant_message") {
    const model = text(data["model"]);
    const provider = text(data["provider"]);
    if (model) {
      const modelId =
        model.includes("/") || !provider ? model : `${provider}/${model}`;
      return { modelId };
    }
  }
  return current;
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/** Allowlist model-call diagnostics; never expose opaque provider metadata. */
export function threadEventModelCall(
  data: ThreadEvent["data"],
): ThreadReportEvent["modelCall"] {
  if (data.type !== "assistant_message") return undefined;
  const usage = extractGenAiUsageSummary(data);
  const provider = text(data["provider"]);
  const api = text(data["api"]);
  const stopReason = text(data["stopReason"]);
  return {
    ...(provider ? { provider } : undefined),
    ...(api ? { api } : undefined),
    ...(stopReason ? { stopReason } : undefined),
    ...(hasAgentTurnUsage(usage) ? { usage } : undefined),
  };
}
