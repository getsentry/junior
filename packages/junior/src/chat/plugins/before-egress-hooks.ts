import type { AppContext } from "@/app/context-types";
import type { PluginGrant } from "@sentry/junior-plugin-api";
import {
  basePluginContext,
  withPluginHookSpan,
} from "@/chat/plugins/hook-context";
import { createPluginDecider } from "@/chat/plugins/model";
import { createPluginState } from "@/chat/plugins/state";

/** One credentialed request, as `beforeEgress` hooks see it. */
export interface BeforeEgressInput {
  bodyText?: string;
  bodyTruncated?: boolean;
  conversationId?: string;
  grant: Pick<PluginGrant, "access" | "name">;
  method: string;
  provider: string;
  upstreamUrl: URL;
}

/**
 * Run every plugin's `beforeEgress` hook in registration order. A hook that
 * throws `EgressPolicyDenied` blocks the request, and the caller turns it
 * into a 403. Any other error also reaches the caller.
 */
export async function runBeforeEgressHooks(
  app: Pick<AppContext, "config" | "plugins" | "sql" | "state">,
  input: BeforeEgressInput,
): Promise<void> {
  const { conversationId } = input;
  for (const plugin of app.plugins) {
    const hook = plugin.hooks?.beforeEgress;
    if (!hook) continue;
    const pluginName = plugin.manifest.name;
    // oxlint-disable-next-line no-await-in-loop -- A denial stops the hooks after it.
    await withPluginHookSpan(pluginName, "beforeEgress", async () => {
      await hook({
        ...basePluginContext(app, plugin),
        // Egress callers do not get the event store, so this decision cost
        // is not a Conversation cost event.
        decider: createPluginDecider(app.config, pluginName),
        grant: { access: input.grant.access, name: input.grant.name },
        provider: input.provider,
        request: {
          ...(input.bodyText !== undefined
            ? { bodyText: input.bodyText }
            : undefined),
          ...(input.bodyTruncated ? { bodyTruncated: true } : undefined),
          ...(conversationId ? { conversationId } : undefined),
          method: input.method,
          url: input.upstreamUrl.toString(),
        },
        state: createPluginState(app, pluginName),
      });
    });
  }
}
