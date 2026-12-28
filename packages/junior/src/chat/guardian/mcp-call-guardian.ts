import type { BaseContext } from "@/base-context";
import type { PluginsContext } from "@/chat/plugins/context";
import * as z from "zod";
import {
  actionFromGuardian,
  guardianContext,
} from "@/chat/guardian/call-facts";
import type { PluginRegistration } from "@sentry/junior-plugin-api";
import type { PluginCatalogRuntime } from "@/chat/plugins/registry";
import type { ActionDescription } from "@/chat/tool-support/action-description";

export interface GuardianPlugins {
  registrations: readonly PluginRegistration[];
  catalog: Pick<PluginCatalogRuntime, "getDefinition">;
}

export async function mcpCallGuardian(args: {
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<PluginsContext, "pluginServices" | "plugins" | "catalog">;
  plugins: GuardianPlugins;
  provider: string;
  toolName: string;
  input: unknown;
  threadIds(): Promise<string[]>;
}): Promise<ActionDescription> {
  const prefix = `mcp__${args.provider}__`;
  const tool = args.toolName.startsWith(prefix)
    ? args.toolName.slice(prefix.length)
    : args.toolName;
  const parsed = z.record(z.string(), z.unknown()).safeParse(args.input);
  const guardian = args.plugins.registrations.find(
    (candidate) => candidate.manifest.name === args.provider,
  )?.hooks?.guardian?.tools?.[tool];
  if (guardian) {
    return actionFromGuardian(
      await guardian(
        parsed.success ? parsed.data : {},
        guardianContext(args.app, {
          plugin: args.provider,
          threadIds: args.threadIds,
        }),
      ),
    );
  }
  const audience = args.plugins.catalog.getDefinition(args.provider)?.manifest
    .mcp?.guardian?.audience;
  return audience ? { target: { ref: args.provider, audience } } : {};
}
