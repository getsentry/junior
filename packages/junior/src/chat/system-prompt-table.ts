import type { BotNames } from "@/chat/bot-name";
import type { Platform, PluginRegistration } from "@sentry/junior-plugin-api";
import { getPluginSystemPromptContributions } from "@/chat/plugins/system-prompt-hook";
import {
  buildCoreSystemPromptSections,
  buildPluginSystemPromptContributions,
  buildThreadSystemPromptSection,
  readSystemPromptFilesForBuild,
  type SystemPromptFiles,
  type SystemPromptSection,
} from "@/chat/prompt";
import type { PromptMode } from "@/chat/system-prompt-rules";

export type SystemPromptTable = Record<
  Platform,
  Record<PromptMode, SystemPromptSection[]>
>;

export type BuiltSystemPrompts = {
  systemPrompts: SystemPromptTable;
  personality: string;
};

export async function buildPluginSections(
  plugins: readonly PluginRegistration[],
  platform: Platform,
): Promise<SystemPromptSection[]> {
  const text = buildPluginSystemPromptContributions(
    await getPluginSystemPromptContributions(plugins, platform),
  );
  return text ? [{ name: "plugins", text }] : [];
}

export function buildModeSections(args: {
  platform: Platform;
  mode: PromptMode;
  bot: BotNames;
  pluginSections: SystemPromptSection[];
  files: SystemPromptFiles;
}): SystemPromptSection[] {
  return [
    ...buildCoreSystemPromptSections(args.files),
    buildThreadSystemPromptSection(args.platform, args.mode, args.bot),
    ...args.pluginSections,
  ];
}

async function buildPlatformSections(
  plugins: readonly PluginRegistration[],
  platform: Platform,
  bot: BotNames,
  files: SystemPromptFiles,
): Promise<Record<PromptMode, SystemPromptSection[]>> {
  const pluginSections = await buildPluginSections(plugins, platform);
  const sections = (mode: PromptMode) =>
    buildModeSections({ platform, mode, bot, pluginSections, files });
  return {
    automation: sections("automation"),
    child_agent: sections("child_agent"),
    conversation: sections("conversation"),
    lead: sections("lead"),
    thread: sections("thread"),
  };
}

export async function buildSystemPrompts(
  plugins: readonly PluginRegistration[],
  bot: BotNames,
  home: string,
): Promise<BuiltSystemPrompts> {
  const files = readSystemPromptFilesForBuild(home);
  const [slack, local] = await Promise.all([
    buildPlatformSections(plugins, "slack", bot, files),
    buildPlatformSections(plugins, "local", bot, files),
  ]);
  return { systemPrompts: { slack, local }, personality: files.soul };
}
