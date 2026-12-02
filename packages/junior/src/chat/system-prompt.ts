import type { AppContext } from "@/app/context-types";
import type { Platform } from "@sentry/junior-plugin-api";
import { getRegistrations } from "@/chat/plugins/hooks/registry";
import { readPersonality, readSystemPromptFiles } from "@/chat/prompt";
import type { PromptMode } from "@/chat/system-prompt-rules";
import {
  buildModeSections,
  buildPluginSections,
  type BuiltSystemPrompts,
} from "@/chat/system-prompt-table";
import { isMissingVirtualModule } from "@/virtual-module";

const SYSTEM_PROMPTS_MODULE = "#junior/system-prompts";

/** Tell whether this code runs in a `juniorNitro()` build. */
async function hasVirtualConfig(): Promise<boolean> {
  try {
    await import("#junior/config");
    return true;
  } catch (error) {
    if (!isMissingVirtualModule(error, "#junior/config")) {
      throw error;
    }
    return false;
  }
}

async function readBuiltSystemPrompts(): Promise<
  BuiltSystemPrompts | undefined
> {
  try {
    return await import("#junior/system-prompts");
  } catch (error) {
    if (!isMissingVirtualModule(error, SYSTEM_PROMPTS_MODULE)) {
      throw error;
    }
    // A build that bundles `#junior/config` must also bundle the system
    // prompts. Without this check, it would run plugin hooks per Turn.
    if (await hasVirtualConfig()) {
      throw new Error(
        `${SYSTEM_PROMPTS_MODULE} is missing from this juniorNitro() build`,
        { cause: error },
      );
    }
    return undefined;
  }
}

/**
 * Give the system prompt of every Turn on this deployment for one platform
 * and Prompt mode. A `juniorNitro()` build reads it from the table that the
 * build made, and throws if the table is missing. With no build, such as in
 * `nitro dev`, the CLI and tests, it builds the sections of that platform and
 * mode from the registered plugins and the files in `app.paths.home`.
 */
export async function buildDeploymentSystemPrompt(
  app: Pick<
    AppContext,
    "config" | "paths" | "plugins" | "slackUsers" | "sql" | "state" | "stores"
  >,
  platform: Platform,
  mode: PromptMode,
  botName: string,
): Promise<string> {
  const built = await readBuiltSystemPrompts();
  const sections = built
    ? built.systemPrompts[platform][mode]
    : buildModeSections({
        platform,
        mode,
        botName,
        pluginSections: await buildPluginSections(
          getRegistrations(app),
          platform,
        ),
        files: readSystemPromptFiles(app.paths.home),
      });
  return sections.map((section) => section.text).join("\n\n");
}

/**
 * Give the personality that this deployment's system prompt holds: from the
 * build, or with no build, from `SOUL.md` in `app.paths.home`.
 */
export async function readDeploymentPersonality(
  app: Pick<AppContext, "paths">,
): Promise<string> {
  const built = await readBuiltSystemPrompts();
  return built ? built.personality : readPersonality(app.paths.home);
}
