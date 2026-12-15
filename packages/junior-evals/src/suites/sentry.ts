import path from "node:path";

export const sentrySuite = {
  name: "sentry",
  provide: {
    agentOptionsModule: path.resolve(__dirname, "sentry-agent-options.ts"),
  },
};
