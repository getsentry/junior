import type { AppContext } from "@/app/context-types";
import type { PluginTickets } from "@sentry/junior-plugin-api";
import { subjectRecordKinds } from "@/chat/inbox-items/subject-links";
import { recordAnnotatedTicket, removeTicket } from "./store";

/** Return one plugin's view of Junior's Tickets. */
export function createPluginTickets(
  app: Pick<AppContext, "plugins" | "sql">,
  provider: string,
): PluginTickets {
  return {
    async recordAnnotated(input) {
      await recordAnnotatedTicket(
        app.sql.db(),
        provider,
        subjectRecordKinds(app.plugins, "ticket", provider),
        input,
      );
    },
    async remove(providerId) {
      await removeTicket(app.sql.db(), provider, providerId);
    },
  };
}
