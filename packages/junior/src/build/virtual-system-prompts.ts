import type { Nitro } from "nitro/types";
import type { PluginRegistration } from "@sentry/junior-plugin-api";
import type { BotNames } from "@/chat/bot-name";

export function injectVirtualSystemPrompts(
  nitro: Nitro,
  options: {
    bot: BotNames;
    home: string;
    loadPlugins: () => Promise<PluginRegistration[]>;
  },
): void {
  nitro.options.virtual["#junior/system-prompts"] = async () => {
    const { buildSystemPrompts } = await import("@/chat/system-prompt-table");
    const built = await buildSystemPrompts(
      await options.loadPlugins(),
      options.bot,
      options.home,
    );
    return [
      `export const systemPrompts = ${JSON.stringify(built.systemPrompts)};`,
      `export const personality = ${JSON.stringify(built.personality)};`,
    ].join("\n");
  };
}
