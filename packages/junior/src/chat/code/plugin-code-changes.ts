import type { AppContext } from "@/app/context-types";
import type { PluginCodeChanges } from "@sentry/junior-plugin-api";
import { subjectRecordKinds } from "@/chat/inbox-items/subject-links";
import {
  associateCodeChangeConversations,
  associateCodeChangeRequesters,
  listCodeChanges,
  recordAnnotatedCodeChange,
  recordCodeChange,
  recordCodeChangeActivity,
  recordCodeRepository,
} from "./store";

/** Connect a plugin to Junior's code records. */
export function createPluginCodeChanges(
  app: Pick<AppContext, "plugins" | "sql">,
  provider: string,
): PluginCodeChanges {
  return {
    async associateConversations(input) {
      await associateCodeChangeConversations(app.sql.db(), provider, input);
    },
    async associateRequesters(input) {
      await associateCodeChangeRequesters(app.sql.db(), provider, input);
    },
    async list(filter) {
      return await listCodeChanges(app.sql.db(), provider, filter);
    },
    async record(input) {
      await recordCodeChange(app.sql.db(), provider, input);
    },
    async recordAnnotated(input) {
      await recordAnnotatedCodeChange(
        app.sql.db(),
        provider,
        subjectRecordKinds(app.plugins, "codeChange", provider),
        input,
      );
    },
    async recordActivity(input) {
      await recordCodeChangeActivity(app.sql.db(), provider, input);
    },
    async recordRepository(input) {
      await recordCodeRepository(app.sql.db(), provider, input);
    },
  };
}
