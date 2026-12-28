import type { SignedInOperation } from "@/operations/operation";
import { activateAutomationVersionOperation } from "./operations/activate-automation-version";
import { createAutomationOperation } from "./operations/create-automation";
import { deleteAutomationOperation } from "./operations/delete-automation";
import { getAutomationEditOperation } from "./operations/get-automation-edit";
import { getAutomationEventCatalogOperation } from "./operations/get-automation-event-catalog";
import { getAutomationModelsOperation } from "./operations/get-automation-models";
import { getAutomationOperation } from "./operations/get-automation";
import { listAutomationExecutionsOperation } from "./operations/list-automation-executions";
import { listAutomationRunsOperation } from "./operations/list-automation-runs";
import { listAutomationVersionsOperation } from "./operations/list-automation-versions";
import { listRecentAutomationRunsOperation } from "./operations/list-recent-automation-runs";
import { previewAutomationScheduleOperation } from "./operations/preview-automation-schedule";
import { runAutomationNowOperation } from "./operations/run-automation-now";
import { searchAutomationsOperation } from "./operations/search-automations";
import { setAutomationLifecycleOperation } from "./operations/set-automation-lifecycle";
import { updateAutomationOperation } from "./operations/update-automation";

export const automationOperations: readonly SignedInOperation[] = [
  searchAutomationsOperation,
  createAutomationOperation,
  getAutomationEventCatalogOperation,
  getAutomationModelsOperation,
  listRecentAutomationRunsOperation,
  getAutomationOperation,
  getAutomationEditOperation,
  previewAutomationScheduleOperation,
  listAutomationExecutionsOperation,
  updateAutomationOperation,
  setAutomationLifecycleOperation,
  runAutomationNowOperation,
  deleteAutomationOperation,
  listAutomationRunsOperation,
  listAutomationVersionsOperation,
  activateAutomationVersionOperation,
];
