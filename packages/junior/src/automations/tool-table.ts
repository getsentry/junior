import { runBuiltTool, staticTool, toolTable } from "@/chat/tool-tables/table";
import { operationTool } from "@/chat/tool-tables/operation";
import { createThreadSearchEmbedder } from "@/threads/embedding";
import { activateAutomationVersionOperation } from "./operations/activate-automation-version";
import { deleteAutomationOperation } from "./operations/delete-automation";
import { listAutomationVersionsOperation } from "./operations/list-automation-versions";
import { runAutomationNowOperation } from "./operations/run-automation-now";
import { searchAutomationsOperation } from "./operations/search-automations";
import {
  automationToolContext,
  automationToolsDisabledReason,
} from "./tool-access";
import { createAutomationTool } from "./tools/create";
import {
  createListAutomationRunsTool,
  listAutomationRunsToolDefinition,
} from "./tools/list-runs";
import { createUpdateAutomationTool } from "./tools/update";

const PERSON_TURNS = { disabledReason: automationToolsDisabledReason };

export const automationTools = toolTable({
  createAutomation: runBuiltTool(
    ({ catalog, context, options }) =>
      createAutomationTool(
        context.app,
        automationToolContext(context),
        catalog,
        options.automationSkills,
      ),
    PERSON_TURNS,
  ),
  searchAutomations: operationTool(searchAutomationsOperation, PERSON_TURNS),
  updateAutomation: runBuiltTool(
    ({ catalog, context, options }) =>
      createUpdateAutomationTool(
        context.app,
        automationToolContext(context),
        catalog,
        options.automationSkills,
      ),
    PERSON_TURNS,
  ),
  deleteAutomation: operationTool(deleteAutomationOperation, PERSON_TURNS),
  runAutomationNow: operationTool(runAutomationNowOperation, PERSON_TURNS),
  listAutomationRuns: staticTool(
    listAutomationRunsToolDefinition,
    ({ context: { app, threadId }, modelCost }) =>
      createListAutomationRunsTool({
        app,
        threadId,
        db: app.sql.db(),
        embedder: createThreadSearchEmbedder(app, modelCost),
      }),
  ),
  listAutomationVersions: operationTool(
    listAutomationVersionsOperation,
    PERSON_TURNS,
  ),
  activateAutomationVersion: operationTool(
    activateAutomationVersionOperation,
    PERSON_TURNS,
  ),
});
