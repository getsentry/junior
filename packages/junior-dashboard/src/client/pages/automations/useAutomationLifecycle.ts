import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  automationEditSchema,
  type AutomationListItem,
} from "@sentry/junior/api/schema";

import { useToastManager } from "../../components/ui/toast";
import { fetchDashboardJson, post } from "../../http";
import { refreshChangedAutomation } from "../../inbox/inboxQueries";

export function useAutomationLifecycle(
  automation: AutomationListItem,
  action: "pause" | "resume",
) {
  const toast = useToastManager();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async () => {
      const path = `/api/automations/${encodeURIComponent(automation.id)}`;
      const current = await fetchDashboardJson(
        automationEditSchema,
        `${path}/edit`,
      );
      if (current.status !== automation.status) {
        throw new Error(
          "The Automation changed. Reload the page before trying again.",
        );
      }
      return post(automationEditSchema, `${path}/lifecycle`, {
        action,
        revision: current.revision,
      });
    },
    onSuccess: async (updated) => {
      await refreshChangedAutomation(queryClient, updated);
      if (updated.status === "blocked")
        toast.add({
          title: "Automation is still blocked",
          description: "Fix the reported requirement before resuming again.",
          type: "warning",
        });
    },
  });
}
