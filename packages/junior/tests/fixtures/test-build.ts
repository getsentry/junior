import type { JuniorBuild } from "@/app/build";
import { resolveAppPaths } from "@/chat/discovery";
import { buildSystemPrompts } from "@/chat/system-prompt-table";

/**
 * Build what a `juniorNitro()` build with no plugins bundles, for
 * `createApp({ build })`. `overrides` sets the dashboard and other build
 * values. The system prompts use `botName`, as a build does.
 */
export async function createTestBuild(
  overrides: Partial<Omit<JuniorBuild, "systemPrompts">> = {},
): Promise<JuniorBuild> {
  const botName = overrides.botName ?? "junior";
  const botSlackName = overrides.botSlackName ?? botName;
  return {
    pluginRuntimeRegistrations: [],
    ...overrides,
    botName,
    botSlackName,
    systemPrompts: await buildSystemPrompts(
      [],
      { name: botName, slackUserName: botSlackName },
      resolveAppPaths().home,
    ),
  };
}
