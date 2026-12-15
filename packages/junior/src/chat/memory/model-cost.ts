import type {
  PluginThreadEventCostDay,
  PluginThreadEventStats,
} from "@sentry/junior-plugin-api";
import { pluginModelCostEventNames } from "@sentry/junior-plugin-api";

type MemoryCostFlow = {
  eventName: "memories_captured" | "memories_recalled";
  source: "task" | "userPrompt";
};

export const extractionCostFlow: MemoryCostFlow = {
  eventName: "memories_captured",
  source: "task",
};

export const recallCostFlow: MemoryCostFlow = {
  eventName: "memories_recalled",
  source: "userPrompt",
};

function withModelCost(
  eventDays: PluginThreadEventCostDay[],
  modelDays: PluginThreadEventCostDay[],
): PluginThreadEventCostDay[] {
  return eventDays.map((day, index) => ({
    ...day,
    costUsd: day.costUsd + (modelDays[index]?.costUsd ?? 0),
  }));
}

export async function memoryCostsByDay(
  stats: PluginThreadEventStats,
  flow: MemoryCostFlow,
  days: 7 | 30 | 90,
): Promise<PluginThreadEventCostDay[]> {
  const [eventDays, modelDays] = await Promise.all([
    stats.costsByDay({ days, eventName: flow.eventName }),
    stats.costsByDay({
      days,
      eventName: pluginModelCostEventNames[flow.source],
    }),
  ]);
  return withModelCost(eventDays, modelDays);
}

export async function memoryCostsByHour(
  stats: PluginThreadEventStats,
  flow: MemoryCostFlow,
  hours: number,
): Promise<PluginThreadEventCostDay[]> {
  const [eventHours, modelHours] = await Promise.all([
    stats.costsByHour({ eventName: flow.eventName, hours }),
    stats.costsByHour({
      eventName: pluginModelCostEventNames[flow.source],
      hours,
    }),
  ]);
  return withModelCost(eventHours, modelHours);
}
