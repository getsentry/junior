import type { BaseContext } from "@/base-context";
import type { PluginsContext } from "@/chat/plugins/context";
import type { GuardianContext } from "@sentry/junior-plugin-api";
import * as z from "zod";
import { createPluginCodeChanges } from "@/chat/code/plugin-code-changes";
import { credentialContextForActor } from "@/chat/credentials/context";
import { createPluginEgress } from "@/chat/egress/plugin";
import { createPluginCache } from "@/chat/plugins/cache";
import type { ActionDescription } from "@/chat/tool-support/action-description";

const GUARDIAN_FACTS_ACTOR = { platform: "system", name: "guardian" } as const;

export function guardianContext(
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<PluginsContext, "plugins" | "catalog">,
  args: {
    plugin: string;
    threadIds(): Promise<string[]>;
  },
): GuardianContext {
  const codeChanges = createPluginCodeChanges(app, args.plugin);
  return {
    cache: createPluginCache(app, args.plugin),
    egress: createPluginEgress(app, {
      credentialContext: credentialContextForActor(GUARDIAN_FACTS_ACTOR),
      pluginAuth: { async handleAuthRequired() {} },
    }),
    codeChanges: { list: async (filter) => await codeChanges.list(filter) },
    threadIds: args.threadIds,
  };
}

const guardianResultSchema = z.object({
  target: z.string().min(1),
  audience: z.enum(["internal", "world"]),
  decision: z.enum(["allow", "ask", "deny"]).optional(),
  reason: z.string().min(1).optional(),
});

export function actionFromGuardian(result: unknown): ActionDescription {
  const { target, audience, decision, reason } =
    guardianResultSchema.parse(result);
  return {
    target: { ref: target, audience },
    ...(decision
      ? { toolDecision: { decision, ...(reason ? { reason } : undefined) } }
      : undefined),
  };
}
