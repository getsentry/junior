import { REPORT_BLOCKED_TOOL_NAME } from "@/chat/blocked-report";
import type { EngineAppContext } from "@/chat/core-hooks/engine-app-context";
import {
  disabledUnless,
  staticTool,
  toolTable,
  type ToolTable,
} from "@/chat/tool-tables/table";
import type { InboxItemToolServices } from "./tool-support";
import {
  askUserQuestionToolDefinition,
  createAskUserQuestionTool,
} from "./tools/ask-user-question";
import {
  createSearchInboxItemsTool,
  searchInboxItemsToolDefinition,
} from "./tools/search";
import {
  createUpdateInboxItemTool,
  updateInboxItemToolDefinition,
} from "./tools/update";

const INBOX_TURNS = disabledUnless(
  ({ inbox }) => inbox,
  `A child agent cannot use the Inbox. Use ${REPORT_BLOCKED_TOOL_NAME} to tell the parent agent what needs a person.`,
);

export function inboxTools<TApp extends EngineAppContext>(
  services: (app: TApp) => InboxItemToolServices,
): ToolTable<TApp> {
  return toolTable<TApp>({
    askUserQuestion: staticTool(
      askUserQuestionToolDefinition,
      ({ context }) =>
        createAskUserQuestionTool(context, services(context.app)),
      INBOX_TURNS,
    ),
    searchInboxItems: staticTool(
      searchInboxItemsToolDefinition,
      ({ context }) =>
        createSearchInboxItemsTool(context, services(context.app)),
      INBOX_TURNS,
    ),
    updateInboxItem: staticTool(
      updateInboxItemToolDefinition,
      ({ context }) =>
        createUpdateInboxItemTool(context, services(context.app)),
      INBOX_TURNS,
    ),
  });
}
