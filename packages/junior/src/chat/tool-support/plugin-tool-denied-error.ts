const NOT_RUN_LINE = "This action was blocked by policy and was not executed.";
const RAN_LINE =
  "This action ran, but policy rejected its result. Its changes may still be in place.";
const PLUGIN_DENIAL_INSTRUCTIONS = [
  "Do not retry it or reach the same result through a workaround or another tool.",
  "Stop and explain what was blocked and why.",
].join("\n");

export class PluginToolDeniedError extends Error {
  constructor(reason: string, options: { ran?: boolean } = {}) {
    super(
      `${options.ran ? RAN_LINE : NOT_RUN_LINE}\n${PLUGIN_DENIAL_INSTRUCTIONS}\nReason: ${reason}`,
    );
    this.name = "PluginToolDeniedError";
  }
}
