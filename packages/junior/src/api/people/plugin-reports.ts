import type { AppContext } from "@/app/context-types";
import type { User } from "@sentry/junior-plugin-api";
import {
  pluginOperationalReportFeedSchema,
  type PluginOperationalReportFeed,
} from "@/reporting-schema";
import { findUserByEmail } from "@/chat/plugins/viewer";

/** Read sanitized person-scoped plugin reports for one profile subject. */
export async function readPeoplePluginReports(
  app: Pick<
    AppContext,
    "config" | "plugins" | "slackUsers" | "sql" | "state" | "stores"
  >,
  args: {
    email: string;
    viewer: User;
  },
): Promise<PluginOperationalReportFeed> {
  const nowMs = Date.now();
  const subject = await findUserByEmail(app, args.email);
  if (!subject) {
    return pluginOperationalReportFeedSchema.parse({
      generatedAt: new Date(nowMs).toISOString(),
      reports: [],
      source: "plugins",
    });
  }
  const { getPluginProfileReports } =
    await import("@/chat/plugins/hooks/reports");
  return pluginOperationalReportFeedSchema.parse({
    generatedAt: new Date(nowMs).toISOString(),
    reports: await getPluginProfileReports(app, {
      nowMs,
      subject,
      viewer: args.viewer,
    }),
    source: "plugins",
  });
}
