import type { BaseContext } from "@/base-context";
import type { PluginsContext } from "@/chat/plugins/context";
import type { User } from "@sentry/junior-plugin-api";
import {
  pluginOperationalReportFeedSchema,
  type PluginOperationalReportFeed,
} from "@/reporting-schema";
import { findUserByEmail } from "@/chat/identities/viewer";

export async function readPeoplePluginReports(
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<PluginsContext, "plugins" | "coreRegistrations">,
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
    await import("@/chat/plugin-hooks/reports");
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
