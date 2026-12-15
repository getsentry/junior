import type { AppContext } from "@/app/context-types";
import type { PluginDirectoryGroups } from "@sentry/junior-plugin-api";
import { parseEmail } from "@/chat/identities/trust";
import { listDueDirectoryGroups, replaceDirectoryGroupMembers } from "./sql";

function configuredDirectoryGroups(config: AppContext["config"]): string[] {
  return [
    ...new Set([
      ...config.trust.allowedGroups,
      ...config.trust.credentialProbingGroups,
    ]),
  ];
}

export function createPluginDirectoryGroups(
  app: Pick<AppContext, "config" | "sql">,
  args: { nowMs: number; plugin: string },
): PluginDirectoryGroups {
  const groups = configuredDirectoryGroups(app.config);
  return {
    async listDue() {
      return await listDueDirectoryGroups(app.sql.db(), groups, args.nowMs);
    },
    async replaceMembers(input) {
      const group = input.group.trim().toLowerCase();
      if (!groups.includes(group)) {
        throw new Error(`Directory group ${group} is not configured`);
      }
      const memberEmails = input.memberEmails.flatMap((value) => {
        const email = parseEmail(value)?.email;
        return email ? [email] : [];
      });
      await replaceDirectoryGroupMembers(app.sql, {
        group,
        memberEmails,
        nowMs: args.nowMs,
        syncedBy: args.plugin,
      });
    },
  };
}
