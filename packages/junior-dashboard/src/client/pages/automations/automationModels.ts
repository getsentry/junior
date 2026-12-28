import {
  automationModelsSchema,
  type AutomationModels,
} from "@sentry/junior/api/schema";
import { useQuery } from "@tanstack/react-query";
import { fetchDashboardJson } from "../../http";

export function useAutomationModels(): AutomationModels | undefined {
  return useQuery({
    queryKey: ["dashboard", "automation-models"],
    queryFn: ({ signal }) =>
      fetchDashboardJson(
        automationModelsSchema,
        "/api/automations/models",
        signal,
      ),
    retry: false,
  }).data;
}

export function automationModelName(
  catalog: AutomationModels | undefined,
  modelId: string | null | undefined,
): string {
  const id = modelId ?? catalog?.defaultModelId;
  if (!id) return "Default model";
  const name = catalog?.models.find((model) => model.id === id)?.name ?? id;
  return modelId ? name : `${name} (default)`;
}
