import path from "node:path";

export const memorySuite = {
  name: "memory",
  provide: {
    agentOptionsModule: path.resolve(__dirname, "memory-agent-options.ts"),
  },
};
