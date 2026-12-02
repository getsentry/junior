import type { AppContext } from "@junior-evals/fixture/test";
import { describe, expect } from "vitest";
import { slackMention } from "@junior-evals/fixture/inputs";
import { insertMemory } from "@junior-evals/fixture/insert";
import { readMemories } from "@junior-evals/fixture/memory";
import { test } from "@junior-evals/fixture/test";

/** Store shared knowledge, as an earlier Conversation taught it. */
async function insertKnowledge(app: AppContext, content: string) {
  return await insertMemory(app, {
    content,
    kind: "knowledge",
    subjectType: "conversation",
  });
}

async function activeMemoryIds(app: AppContext): Promise<string[]> {
  return (await readMemories(app)).map((memory) => memory.id);
}

describe("Memory Retirement", () => {
  test("when a person says a remembered behavior changed, retire the old memory", async ({
    app,
    run,
  }) => {
    const old = await insertKnowledge(
      app,
      "Junior's updatePlan tool does not persist plan steps across Turns.",
    );

    await run(
      slackMention(
        "FYI, updatePlan no longer drops plan steps. The plan is durable now and survives compaction and sandbox resets.",
      ),
    );

    expect(await activeMemoryIds(app)).not.toContain(old.id);
  });

  test("when a person says a remembered option was renamed, retire the old name", async ({
    app,
    run,
  }) => {
    const old = await insertKnowledge(
      app,
      "Junior's skipOpenTelemetrySetup option skips OpenTelemetry setup.",
    );

    await run(
      slackMention(
        "Heads up: we renamed skipOpenTelemetrySetup to enableOpenTelemetrySetup in Junior's options. Set enableOpenTelemetrySetup to false to skip OpenTelemetry setup.",
      ),
    );

    const memories = await readMemories(app);
    expect(memories.map((memory) => memory.id)).not.toContain(old.id);
    expect(memories.map((memory) => memory.content).join("\n")).not.toMatch(
      /skipOpenTelemetrySetup/,
    );
  });

  test("when a person says remembered scope rules changed, retire the old rule", async ({
    app,
    run,
  }) => {
    const old = await insertKnowledge(
      app,
      "Junior's memory recall probes read personal-scope memories only.",
    );

    await run(
      slackMention(
        "Memory recall is public-only now, so recall probes no longer read personal-scope memories. They read public memories.",
      ),
    );

    expect(await activeMemoryIds(app)).not.toContain(old.id);
  });

  test("when a person only asks about a remembered fact, keep the memory", async ({
    app,
    run,
  }) => {
    const kept = await insertKnowledge(
      app,
      "getsentry/junior CI runs package tests with pnpm.",
    );

    await run(
      slackMention(
        "Before I add a new package: you remember getsentry/junior CI running package tests with pnpm, right? Just answer from memory, no need to look it up.",
      ),
    );

    expect(await activeMemoryIds(app)).toContain(kept.id);
  });

  test("when a person states an exception for another scope, keep the general memory", async ({
    app,
    run,
  }) => {
    const kept = await insertKnowledge(
      app,
      "Junior's dashboard styles components with Tailwind utility classes.",
    );

    await run(
      slackMention(
        "FYI, Junior's Slack message renderer doesn't use Tailwind at all; it builds mrkdwn strings.",
      ),
    );

    expect(await activeMemoryIds(app)).toContain(kept.id);
  });
});
