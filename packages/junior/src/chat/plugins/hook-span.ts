import { withSpan, type SetSpanAttributes } from "@/chat/logging";

export async function withPluginHookSpan<T>(
  pluginName: string,
  hookName:
    | "afterToolExecute"
    | "beforeMcpTool"
    | "beforeToolExecute"
    | "commandEnv"
    | "sandboxPrepare"
    | "userPrompt",
  callback: (setSpanAttributes: SetSpanAttributes) => Promise<T>,
): Promise<T> {
  return await withSpan(
    `plugin.hook ${hookName}`,
    "plugin.hook",
    {},
    callback,
    {
      "app.plugin.name": pluginName,
      "app.plugin.hook": hookName,
    },
  );
}
