import path from "node:path";

const evalsPackageRoot = path.resolve(__dirname, "../..");

export const codingSuite = {
  name: "coding",
  env: {
    SKILL_DIRS: path.resolve(evalsPackageRoot, "fixtures/coding-skills"),
  },
  provide: {
    agentOptionsModule: path.resolve(__dirname, "coding-agent-options.ts"),
  },
};
