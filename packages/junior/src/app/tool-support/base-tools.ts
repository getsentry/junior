import { hasEventCatalogEntries } from "@/chat/events/catalog";
import { buildEventCatalog } from "@/chat/events/runtime-catalog";
import {
  runBuiltTool,
  staticTool,
  toolTable,
  type StaticTool,
} from "@/chat/tool-tables/table";
import { systemHostnameLookup } from "@/chat/tool-support/web/network";
import {
  createListWatchesTool,
  listWatchesToolDefinition,
} from "@/chat/tools/list-watches";
import {
  createReportProgressTool,
  reportProgressToolDefinition,
} from "@/chat/tools/runtime/report-progress";
import { bashToolDefinition, createBashTool } from "@/chat/tools/sandbox/bash";
import {
  createEditFileTool,
  editFileToolDefinition,
} from "@/chat/tools/sandbox/edit-file";
import {
  createReadFileTool,
  readFileToolDefinition,
} from "@/chat/tools/sandbox/read-file";
import {
  createWriteFileTool,
  writeFileToolDefinition,
} from "@/chat/tools/sandbox/write-file";
import {
  createSearchEventTypesTool,
  searchEventTypesToolDefinition,
} from "@/chat/tools/search-event-types";
import { createLoadSkillTool } from "@/chat/tools/skill/load-skill";
import {
  createStopWatchingResourcesTool,
  stopWatchingResourcesToolDefinition,
} from "@/chat/tools/stop-watches";
import {
  createSubmitFeedbackTool,
  submitFeedbackToolDefinition,
} from "@/chat/tools/submit-feedback";
import {
  createSystemTimeTool,
  systemTimeToolDefinition,
} from "@/chat/tools/system-time";
import {
  createWatchEventsTool,
  watchEventsToolDefinition,
} from "@/chat/tools/watch-events";
import {
  createWatchTimerTool,
  watchTimerToolDefinition,
} from "@/chat/tools/watch-timer";
import {
  createWebFetchTool,
  webFetchToolDefinition,
} from "@/chat/tools/web/fetch-tool";
import {
  createWebSearchTool,
  webSearchToolDefinition,
} from "@/chat/tools/web/search";

const hasEvents: StaticTool["when"] = ({ app }) =>
  hasEventCatalogEntries(buildEventCatalog(app));

export const baseTools = toolTable({
  loadSkill: runBuiltTool(({ availableSkills, catalogTools, context, hooks }) =>
    createLoadSkillTool(context.app, availableSkills, {
      onSkillLoaded: hooks.onSkillLoaded,
      catalogTools,
    }),
  ),
  reportProgress: staticTool(reportProgressToolDefinition, () =>
    createReportProgressTool(),
  ),
  systemTime: staticTool(systemTimeToolDefinition, () =>
    createSystemTimeTool(),
  ),
  submitFeedback: staticTool(submitFeedbackToolDefinition, ({ context }) =>
    createSubmitFeedbackTool(context),
  ),
  bash: staticTool(bashToolDefinition, () => createBashTool()),
  readFile: staticTool(readFileToolDefinition, () => createReadFileTool()),
  editFile: staticTool(editFileToolDefinition, () => createEditFileTool()),
  writeFile: staticTool(writeFileToolDefinition, () => createWriteFileTool()),
  webSearch: staticTool(
    webSearchToolDefinition,
    ({ context: { app }, hooks, modelCost }) =>
      createWebSearchTool(
        app,
        app.config.bot.webSearchModelId,
        modelCost,
        hooks.toolOverrides?.webSearch,
      ),
  ),
  webFetch: staticTool(
    webFetchToolDefinition,
    ({ canSendFilesToActiveThread, hooks }) =>
      createWebFetchTool(hooks, {
        canSendFilesToActiveThread,
        lookup: systemHostnameLookup,
      }),
  ),
  watchTimer: staticTool(watchTimerToolDefinition, ({ context }) =>
    createWatchTimerTool(context),
  ),
  searchEventTypes: {
    when: hasEvents,
    definition: ({ app }) =>
      searchEventTypesToolDefinition(buildEventCatalog(app)),
    build: ({ catalog }) => createSearchEventTypesTool(catalog),
  },
  watchEvents: {
    when: hasEvents,
    definition: ({ app }) => watchEventsToolDefinition(buildEventCatalog(app)),
    build: ({ catalog, context }) => createWatchEventsTool(context, catalog),
  },
  listWatches: staticTool(listWatchesToolDefinition, ({ context }) =>
    createListWatchesTool(context),
  ),
  stopWatchingResources: staticTool(
    stopWatchingResourcesToolDefinition,
    ({ context }) => createStopWatchingResourcesTool(context),
  ),
});
