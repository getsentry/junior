import type { BotNames } from "@/chat/bot-name";
import type { BaseContext } from "@/base-context";
import type { PluginsContext } from "@/chat/plugins/context";
import type { TurnStepsContext } from "@/chat/core-hooks/engine-app-context";
import type { Platform } from "@sentry/junior-plugin-api";
import { getRegistrations } from "@/chat/plugins/registrations";
import {
  readPersonality,
  readSystemPromptFiles,
  type SystemPromptFiles,
} from "@/chat/prompt";
import type { PromptMode } from "@/chat/system-prompt-rules";
import {
  buildModeSections,
  buildPluginSections,
} from "@/chat/system-prompt-table";

export async function buildDeploymentSystemPrompt(
  app: Pick<BaseContext, "paths"> &
    Pick<PluginsContext, "plugins" | "coreRegistrations"> &
    Pick<TurnStepsContext, "builtSystemPrompts">,
  platform: Platform,
  mode: PromptMode,
  bot: BotNames,
  files?: SystemPromptFiles,
): Promise<string> {
  const built = app.builtSystemPrompts;
  const sections = built
    ? built.systemPrompts[platform][mode]
    : buildModeSections({
        platform,
        mode,
        bot,
        pluginSections: await buildPluginSections(
          getRegistrations(app),
          platform,
        ),
        files: files ?? readSystemPromptFiles(app.paths.home),
      });
  return sections.map((section) => section.text).join("\n\n");
}

export function readDeploymentPersonality(
  app: Pick<BaseContext, "paths"> &
    Pick<TurnStepsContext, "builtSystemPrompts">,
): string {
  const built = app.builtSystemPrompts;
  return built ? built.personality : readPersonality(app.paths.home);
}
