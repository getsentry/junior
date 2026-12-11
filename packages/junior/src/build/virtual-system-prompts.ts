import type { Nitro } from "nitro/types";
import type { PluginRegistration } from "@sentry/junior-plugin-api";
import type { BotNames } from "@/chat/bot-name";

/**
 * Inject `#junior/system-prompts`: the system prompt sections of every
 * platform and Prompt mode, and the personality they hold. Nitro renders it
 * at build from `loadPlugins()`, `bot`, and the `SOUL.md` and `WORLD.md`
 * in `home`, so plugin `systemPrompt` hooks run only there, and a hook that
 * fails fails the build.
 */
export function injectVirtualSystemPrompts(
  nitro: Nitro,
  options: {
    bot: BotNames;
    home: string;
    loadPlugins: () => Promise<PluginRegistration[]>;
  },
): void {
  nitro.options.virtual["#junior/system-prompts"] = async () => {
    // Load the prompt code only when Nitro renders the module.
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
