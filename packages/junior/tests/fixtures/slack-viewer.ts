import { type AppContext } from "@/app/context";
import type { User } from "@sentry/junior-plugin-api";
import { resolveViewerUserFromSql } from "@/chat/plugins/viewer";

/** A person signed in to the dashboard, linked to a Slack workspace. */
export async function user(
  app: AppContext,
  email: string,
  tenantId = "T123",
): Promise<User> {
  const resolved = await resolveViewerUserFromSql(app, app.sql.db(), email);
  if (!resolved) throw new Error(`no user for ${email}`);
  return {
    ...resolved,
    identities: [
      {
        id: `identity:slack:${email}`,
        provider: "slack",
        providerSubjectId: `U-${email}`,
        providerTenantId: tenantId,
      },
    ],
  };
}
