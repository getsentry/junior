/**
 * The artifacts suite: an install that hosts artifacts, with the GitHub
 * plugin and no skill.
 *
 * A suite is a Vitest project for one directory. It sets the default agent
 * options for its tests. See `src/fixture/test.ts`. The artifact env lives
 * here, so the prompts of other suites, and their recordings, stay the same.
 */
import path from "node:path";

/** Project settings of the artifacts suite. The config adds `include`. */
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
