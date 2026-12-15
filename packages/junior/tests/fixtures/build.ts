import type { JuniorBuild } from "@/app";
import { resolveAppPaths } from "@/chat/discovery";
import { buildSystemPrompts } from "@/chat/system-prompt-table";

export async function createTestBuild(
  build: Partial<JuniorBuild> = {},
): Promise<JuniorBuild> {
  const botName = build.botName ?? "junior";
  const botSlackName = build.botSlackName ?? botName;
  return {
    botName,
    botSlackName,
    pluginRuntimeRegistrations: [],
    systemPrompts: await buildSystemPrompts(
      [],
      { name: botName, slackUserName: botSlackName },
      resolveAppPaths().home,
    ),
    ...build,
  };
}
