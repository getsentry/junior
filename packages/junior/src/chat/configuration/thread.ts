import type { AppContext } from "@/app/context-types";
import { getConfigDefaults } from "@/chat/configuration/defaults";
import type { LocationConfigurationService } from "@/chat/configuration/types";
import { readThreadSpaceConfiguration } from "@/spaces/configuration";

export async function resolveThreadConfiguration(
  app: Pick<AppContext, "config" | "sql">,
  args: {
    configuration?: Record<string, unknown> | undefined;
    conversationId: string;
    locationConfiguration?: LocationConfigurationService | undefined;
  },
): Promise<Record<string, unknown>> {
  const [location, space] = await Promise.all([
    args.locationConfiguration?.resolveValues() ?? {},
    readThreadSpaceConfiguration(app, args.conversationId),
  ]);
  return {
    ...getConfigDefaults(app),
    ...args.configuration,
    ...location,
    ...space,
  };
}
