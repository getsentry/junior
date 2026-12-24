import {
  getCacheHealthOperation,
  getCacheWarmingSavingsOperation,
} from "@/api/cache-warming/operations";
import { getStatsOperation } from "@/api/system/operations";
import { saveUserCustomizationOperation } from "@/api/user-customization/operations";
import { isExperimentalFeatureEnabled } from "@/chat/experimental";
import { forTurnsThat, staticTool, toolTable } from "@/chat/tool-tables/table";
import { operationTool } from "@/chat/tool-tables/operation";
import {
  createRunOperatorSqlTool,
  runOperatorSqlToolDefinition,
} from "@/chat/tools/operator-sql";
import {
  createReadThreadEventTool,
  readThreadEventToolDefinition,
} from "@/chat/tools/read-thread-event";
import {
  createSearchThreadEventsTool,
  searchThreadEventsToolDefinition,
} from "@/chat/tools/search-thread-events";
import {
  createSetConfigurationTool,
  setConfigurationToolDefinition,
} from "@/chat/tools/set-configuration";
import { createThreadSearchEmbedder } from "@/threads/embedding";
import { isEventEmbeddingsEnabled } from "@/threads/event-embedding-config";
import { getThreadStatsOperation } from "@/threads/operations/get-thread-stats";
import { joinThreadOperation } from "@/threads/operations/join-thread";
import { leaveThreadOperation } from "@/threads/operations/leave-thread";
import { updateThreadOperation } from "@/threads/operations/update-thread";

const CUSTOMIZATION_TURNS = forTurnsThat(
  ({ userCustomization }) => userCustomization,
  "Only a person's Turn can change user customization.",
);
const CONFIGURATION_TURNS = forTurnsThat(
  ({ settings }) => settings,
  "Only a person's request changes configuration.",
);

export const personTools = toolTable({
  runOperatorSql: staticTool(
    runOperatorSqlToolDefinition,
    ({ context }) =>
      context.threadPrivacy === "public"
        ? undefined
        : createRunOperatorSqlTool(context.app),
    { when: ({ app }) => isExperimentalFeatureEnabled(app, "operator-tools") },
  ),
  saveUserCustomization: operationTool(saveUserCustomizationOperation, {
    ...CUSTOMIZATION_TURNS,
    when: (scope) =>
      isExperimentalFeatureEnabled(scope.app, "user-customization") &&
      CUSTOMIZATION_TURNS.when(scope),
  }),
  joinThread: operationTool(
    joinThreadOperation,
    forTurnsThat(
      ({ joinLeave }) => joinLeave,
      "Only a person's Turn can join a conversation.",
    ),
  ),
  leaveThread: operationTool(
    leaveThreadOperation,
    forTurnsThat(
      ({ joinLeave }) => joinLeave,
      "Only a person's Turn can leave a conversation.",
    ),
  ),
});

export const threadTools = toolTable({
  setConfiguration: staticTool(
    setConfigurationToolDefinition,
    ({ context }) => createSetConfigurationTool(context),
    {
      ...CONFIGURATION_TURNS,
      disabledReason: (context) =>
        CONFIGURATION_TURNS.disabledReason(context) ??
        (context.locationConfiguration || context.spaceId
          ? undefined
          : "This conversation has no Slack channel or Space, so it has no configuration to change."),
    },
  ),
  updateThread: operationTool(
    updateThreadOperation,
    forTurnsThat(
      ({ settings }) => settings,
      "Only a person's request changes a conversation.",
    ),
  ),
  searchThreadEvents: staticTool(
    searchThreadEventsToolDefinition,
    ({ context, modelCost }) =>
      createSearchThreadEventsTool(
        context,
        isEventEmbeddingsEnabled(context.app)
          ? { embedder: createThreadSearchEmbedder(context.app, modelCost) }
          : undefined,
      ),
  ),
  readThreadEvent: staticTool(readThreadEventToolDefinition, ({ context }) =>
    createReadThreadEventTool(context),
  ),
});

export const statsTools = toolTable({
  getStats: operationTool(getStatsOperation),
  getCacheWarmingSavings: operationTool(getCacheWarmingSavingsOperation),
  getCacheHealth: operationTool(getCacheHealthOperation),
  getThreadStats: operationTool(getThreadStatsOperation),
});
