import { defineJuniorPlugin } from "@sentry/junior-plugin-api";
import { describe, expect, it } from "vitest";
import { createTestAppContext } from "../../fixtures/app-context";
import type { PluginTaskQueueMessage } from "@/chat/plugins/task-queue";
import { useDatabase } from "../../fixtures/sql";

useDatabase();

describe("plugin background tasks", () => {
  it("lets task failures bubble to the queue retry boundary", async () => {
    const { processPluginTask } =
      await import("@/turn-steps/plugin-task-runner");
    const builtApp = createTestAppContext({
      plugins: [
        defineJuniorPlugin({
          manifest: {
            name: "task-failure-demo",
            displayName: "Task Failure Demo",
            description: "Task failure demo",
          },
          tasks: {
            processSession: {
              run() {
                throw new Error("task failure marker");
              },
            },
          },
        }),
      ],
    });
    const message: PluginTaskQueueMessage = {
      name: "processSession",
      params: { threadId: "local:test:failure", sessionId: "turn-1" },
      plugin: "task-failure-demo",
    };

    await expect(processPluginTask(message, { app: builtApp })).rejects.toThrow(
      "task failure marker",
    );
  });

  it("rejects task messages for unregistered plugin tasks", async () => {
    const { processPluginTask } =
      await import("@/turn-steps/plugin-task-runner");
    const message: PluginTaskQueueMessage = {
      name: "processSession",
      params: { threadId: "local:test:missing", sessionId: "turn-1" },
      plugin: "task-registration-demo",
    };
    const secondApp = createTestAppContext({ plugins: [] });

    await expect(
      processPluginTask(message, { app: secondApp }),
    ).rejects.toThrow(
      'Plugin task "task-registration-demo.processSession" is not registered',
    );
  });
});
