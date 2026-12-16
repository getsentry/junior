import path from "node:path";

const evalsPackageRoot = path.resolve(__dirname, "../..");

export const skillsSuite = {
  name: "skills",
  env: {
    SKILL_DIRS: [
      path.resolve(evalsPackageRoot, "fixtures/skills"),
      path.resolve(evalsPackageRoot, "../junior-agent-browser/skills"),
    ].join(path.delimiter),
  },
  provide: {
    agentOptionsModule: path.resolve(__dirname, "skills-agent-options.ts"),
  },
};
