import type { BaseContext } from "@/base-context";
import { getConfigDefaults } from "@/chat/configuration/defaults";
import type { LocationConfigurationService } from "@/chat/configuration/types";
import { readThreadSpaceConfiguration } from "@/chat/configuration/space";

export async function resolveThreadConfiguration(
  app: Pick<BaseContext, "config" | "sql">,
  args: {
    configuration?: Record<string, unknown> | undefined;
    threadId: string;
    locationConfiguration?: LocationConfigurationService | undefined;
  },
): Promise<Record<string, unknown>> {
  const [location, space] = await Promise.all([
    args.locationConfiguration?.resolveValues() ?? {},
    readThreadSpaceConfiguration(app, args.threadId),
  ]);
  return {
    ...getConfigDefaults(app),
    ...args.configuration,
    ...location,
    ...space,
  };
}
