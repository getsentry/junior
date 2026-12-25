import path from "node:path";
import { defineConfig } from "vitest/config";
import behavioral, {
  projectTest,
  resolve,
} from "./vitest.evals.behavioral.config";

const CASE_TIMEOUT_MS = 15 * 60_000;
const IDLE_TIMEOUT_MS = 6 * 60_000;

export default defineConfig({
  resolve,
  test: {
    ...behavioral.test,
    projects: [
      {
        resolve,
        test: {
          ...projectTest,
          name: "context-cost",
          env: {
            EVAL_AI_GATEWAY_BODY_TIMEOUT_MS: "180000",
            JUNIOR_CACHE_WARMING_ENABLED: "false",
            SKILL_DIRS: path.resolve(__dirname, "fixtures/context-cost-skills"),
          },
          provide: { ...projectTest.provide, idleTimeoutMs: IDLE_TIMEOUT_MS },
          include: ["evals/context-cost/**/*.eval.ts"],
          testTimeout: CASE_TIMEOUT_MS,
        },
      },
    ],
  },
});
