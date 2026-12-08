import type { JuniorBuild } from "@/app";
import { resolveAppPaths } from "@/chat/discovery";
import { buildSystemPrompts } from "@/chat/system-prompt-table";

/**
 * Give a `juniorNitro()` build with no plugins, for `createApp({ build })`.
 * `build` sets its fields. The system prompts use its bot name.
 */
export async function createTestBuild(
  build: Partial<JuniorBuild> = {},
): Promise<JuniorBuild> {
  const botName = build.botName ?? "junior";
  return {
    botName,
    botDisplayName: build.botDisplayName ?? botName,
    pluginRuntimeRegistrations: [],
    systemPrompts: await buildSystemPrompts(
      [],
      botName,
      resolveAppPaths().home,
    ),
    ...build,
  };
}
