import path from "node:path";

export const artifactsSuite = {
  name: "artifacts",
  env: {
    JUNIOR_ARTIFACTS_DOMAIN: "artifacts.example.com",
    JUNIOR_ARTIFACTS_REPOSITORY: "https://github.com/acme/artifacts",
  },
  provide: {
    agentOptionsModule: path.resolve(__dirname, "artifacts-agent-options.ts"),
  },
};
