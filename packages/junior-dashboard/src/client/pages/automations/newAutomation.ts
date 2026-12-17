import type { AutomationListItem } from "@sentry/junior/api/schema";
import { useNavigate } from "react-router";

import type { PaneNewAction } from "../../components/layout/PaneNav";
import {
  restoreStoredDraftText,
  takeStoredDraftText,
} from "../../threads/ThreadComposer";
import { FOCUS_REPLY_STATE, COMPOSER_PATH } from "../../threads/threadRoutes";
import { automationPath } from "../../format";

const NEW_AUTOMATION_PROMPT = "Set up an automation that ";

export const AUTOMATION_LIST_SEARCH = "pageSize=100";

export function useNewAutomationAction(): PaneNewAction {
  const navigate = useNavigate();
  return {
    label: "New automation",
    onClick() {
      const draft = takeStoredDraftText("new");
      restoreStoredDraftText(
        "new",
        draft.startsWith(NEW_AUTOMATION_PROMPT)
          ? draft
          : `${NEW_AUTOMATION_PROMPT}${draft}`,
      );
      void navigate(COMPOSER_PATH, { state: FOCUS_REPLY_STATE });
    },
  };
}

export function automationSelectPath(
  automation: Pick<AutomationListItem, "id" | "status">,
): string {
  return automation.status === "completed"
    ? automationPath(automation.id)
    : automationPath(automation.id, "edit");
}
