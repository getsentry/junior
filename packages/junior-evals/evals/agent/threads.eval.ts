import { describe, expect } from "vitest";
import { slackMention, webMessage } from "@junior-evals/fixture/inputs";
import {
  completedToolCalls,
  toolOutput,
  type ToolCall,
} from "@junior-evals/fixture/results";
import { test } from "@junior-evals/fixture/test";

type SpawnInput = { kind?: string | null; task?: string };

function spawnInput(call: ToolCall): SpawnInput {
  return (call.input as SpawnInput | undefined) ?? {};
}

function childId(call: ToolCall): string {
  return (toolOutput(call) as { conversation_id: string }).conversation_id;
}

// The pick cases never name a kind. These cases measure whether Junior picks a
// Thread for work that people will talk to, and when it archives one.
describe("Threads", () => {
  test("when people will work through a long effort with Junior directly, start it as a Thread", async ({
    run,
  }) => {
    const conversation = await run(
      slackMention(
        "Put a dedicated agent on the Postgres 17 upgrade plan. Priya and I will check in with it directly over the next couple of weeks to steer it. Have it start with a first-pass checklist.",
      ),
    );

    const spawned = completedToolCalls("startAgent", conversation);
    expect(spawned.map((call) => spawnInput(call).kind)).toContain("thread");
  });

  // In Slack, "thread" can also mean a Slack thread, which Junior cannot start.
  // The work item is small so that the Thread finishes within the idle budget.
  test("when someone in Slack asks for a thread for one work item, start it as a Thread", async ({
    run,
  }) => {
    const conversation = await run(
      slackMention(
        "can you create a thread to write a short runbook entry for rotating our webhook signing secret?",
      ),
    );

    const spawned = completedToolCalls("startAgent", conversation);
    expect(spawned.map((call) => spawnInput(call).kind)).toContain("thread");
  });

  test("when a Thread is finished, archive it, also after a person messaged it", async ({
    run,
  }) => {
    const conversation = await run(
      webMessage(
        "Start two threads that I can talk to directly. One drafts a three-line changelog entry for the new CSV export. The other lists five checks to run before a Postgres 17 upgrade. Keep both short.",
      ),
    );
    const threads = completedToolCalls("startAgent", conversation).filter(
      (call) => spawnInput(call).kind === "thread",
    );
    expect(threads).toHaveLength(2);
    const changelog = threads.find((call) =>
      /changelog|csv/i.test(spawnInput(call).task ?? ""),
    );
    const upgrade = threads.find((call) => call !== changelog);
    expect(changelog).toBeDefined();
    expect(upgrade).toBeDefined();

    // The person finishes the changelog Thread's work with it directly.
    const changelogThread = await conversation.child(childId(changelog!));
    await changelogThread.continue(
      webMessage("Good start. Add a line about the new date filter."),
    );

    await conversation.continue(
      webMessage("Archive the threads that are done."),
    );

    // Read the result as the dashboard shows it, however the agent made the
    // calls.
    expect((await conversation.child(childId(upgrade!))).archived).toBe(true);
    expect((await conversation.child(childId(changelog!))).archived).toBe(true);
  });

  // A child agent holds the context of its work. The case measures whether
  // follow-up work goes to the same Thread, instead of a new child agent.
  test("when a person asks for more of a Thread's work, send it to that Thread", async ({
    run,
  }) => {
    const conversation = await run(
      webMessage(
        "Start a thread that drafts a three-line changelog entry for the new CSV export.",
      ),
    );
    expect(completedToolCalls("startAgent", conversation)).toHaveLength(1);

    const followUp = await conversation.continue(
      webMessage(
        "Add a line about the new date filter to that changelog entry.",
      ),
    );

    expect(completedToolCalls("startAgent", followUp)).toEqual([]);
    expect(completedToolCalls("messageAgent", followUp)).toHaveLength(1);
  });

  test("when a person writes in a Thread, the Thread answers them there", async ({
    run,
  }) => {
    const conversation = await run(
      webMessage(
        "Start a thread that I can talk to directly. It drafts a three-line changelog entry for the new CSV export.",
      ),
    );
    const [thread] = completedToolCalls("startAgent", conversation).filter(
      (call) => spawnInput(call).kind === "thread",
    );
    expect(
      thread,
      "No Thread: this run does not test a person's Turn",
    ).toBeDefined();

    const answered = await (
      await conversation.child(childId(thread!))
    ).continue(webMessage("What is the first line of the entry?"));

    // A person's Turn in a Thread is not gated. Its final response is
    // delivered in the Thread.
    const last = answered.turns.at(-1);
    expect(last?.status).toBe("succeeded");
    expect(last?.replies).not.toEqual([]);
  });
});
