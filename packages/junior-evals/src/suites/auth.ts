import path from "node:path";

const evalsPackageRoot = path.resolve(__dirname, "../..");

export const authSuite = {
  name: "auth",
  env: {
    SKILL_DIRS: path.resolve(evalsPackageRoot, "fixtures/auth-skills"),
  },
  provide: {
    agentOptionsModule: path.resolve(__dirname, "auth-agent-options.ts"),
  },
};
