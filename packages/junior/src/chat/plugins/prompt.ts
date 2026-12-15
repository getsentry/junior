export interface PluginTurnContext {
  content: Record<string, unknown>;
  kind: string;
  loadedAtMs: number;
  pluginName: string;
  version: number;
}

export interface PluginPromptContributionContext {
  context?: PluginTurnContext;
  id: string;
  pluginName: string;
  text: string;
}

export const PLUGIN_PROMPT_CONTRIBUTION_TOTAL_MAX_CHARS = 16_000;

export function toPromptContributionContext(args: {
  hookName: "systemPrompt" | "userPrompt";
  index: number;
  message: { text: string };
  pluginName: string;
}): PluginPromptContributionContext {
  return {
    id: `${args.hookName}:${args.index}`,
    pluginName: args.pluginName,
    text: args.message.text,
  };
}
