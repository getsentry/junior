import { useMutation, useQueryClient } from "@tanstack/react-query";
import { automationEditSchema } from "@sentry/junior/api/schema";

import { useToastManager } from "../../components/ui/toast";
import { post } from "../../http";
import { refreshChangedAutomation } from "../../inbox/inboxQueries";

export function useRunAutomationNow(id: string) {
  const toast = useToastManager();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () =>
      post(
        automationEditSchema,
        `/api/automations/${encodeURIComponent(id)}/run`,
        {},
      ),
    onSuccess: async (updated) => {
      // oxlint-disable-next-line toast/no-actionless-success -- The run starts up to a minute later, and nothing on screen says that it is queued.
      toast.add({ title: "Run queued", type: "success" });
      await refreshChangedAutomation(queryClient, updated);
    },
  });
}
