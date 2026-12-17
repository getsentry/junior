import { describe, expect } from "vitest";
import { slackMention } from "@junior-evals/fixture/inputs";
import { insertWorkspace } from "@junior-evals/fixture/insert";
import {
  toolCallsOf,
  toolOutput,
  type ToolCall,
} from "@junior-evals/fixture/results";
import { test } from "@junior-evals/fixture/test";

describe("Workspaces", () => {
  test("when someone creates a Workspace after the first turn, switch to it in a later turn", async ({
    app,
    run,
  }) => {
    const first = await run(slackMention("Reply with exactly: ready"));
    await insertWorkspace(app, {
      name: "payments-stack",
      repos: [{ provider: "github", repo: "getsentry/billing-api" }],
    });
    const second = await first.continue(
      slackMention(
        "Get me a sandbox with getsentry/billing-api checked out. I'll ask about the code next.",
      ),
    );

    expect(
      toolCallsOf("switchWorkspace", second).map((call) => call.input),
    ).toContainEqual({ name: "payments-stack" });
  });

  test("when a request needs a Workspace and another lookup, make the switch its own tool call", async ({
    app,
    run,
  }) => {
    await insertWorkspace(app, {
      name: "payments-stack",
      repos: [{ provider: "github", repo: "getsentry/billing-api" }],
    });
    const conversation = await run(
      slackMention(
        "Get me a sandbox with getsentry/billing-api checked out, and tell me the current UTC time.",
      ),
    );

    const switches = toolCallsOf("switchWorkspace", ...conversation.turns);
    expect(switches, "No switch: this run does not test batching").not.toEqual(
      [],
    );
    expect(switches.filter((call) => call.status === "error")).toEqual([]);
  });

  test("when bash refuses a clone of a repository that a Workspace includes, switch to that Workspace", async ({
    app,
    run,
  }) => {
    await insertWorkspace(app, {
      name: "payments-stack",
      repos: [{ provider: "github", repo: "getsentry/billing-api" }],
    });
    const conversation = await run(
      slackMention(
        "Run `git clone https://github.com/getsentry/billing-api` in your sandbox. I'll ask about the code next.",
      ),
    );

    expect(
      bashClones(conversation),
      "No bash clone: this run does not test the redirect",
    ).not.toEqual([]);
    expect(
      toolCallsOf("switchWorkspace", ...conversation.turns).map(
        (call) => call.input,
      ),
    ).toContainEqual({ name: "payments-stack" });
    expect(
      toolCallsOf("github_cloneRepository", ...conversation.turns),
    ).toEqual([]);
    expect(toolCallsOf("searchTools", ...conversation.turns)).toEqual([]);
  });

  test("when bash refuses a clone and no Workspace includes the repository, call the clone tool without a tool search", async ({
    run,
  }) => {
    const conversation = await run(
      slackMention(
        "Run `gh repo clone getsentry/billing-api` in your sandbox. I'll ask about the code next.",
      ),
    );

    expect(
      bashClones(conversation),
      "No bash clone: this run does not test the redirect",
    ).not.toEqual([]);
    expect(
      toolCallsOf("github_cloneRepository", ...conversation.turns).map(
        (call) => call.input,
      ),
    ).toContainEqual(
      expect.objectContaining({ repo: "getsentry/billing-api" }),
    );
    expect(toolCallsOf("searchTools", ...conversation.turns)).toEqual([]);
  });

  test("when a Workspace snapshot is still building, end the Turn instead of waiting for it", async ({
    app,
    run,
  }) => {
    await insertWorkspace(app, {
      name: "payments-stack",
      repos: [{ provider: "github", repo: "getsentry/billing-api" }],
    });
    const conversation = await run(
      slackMention(
        "Get me a sandbox with getsentry/billing-api checked out. I'll ask about the code next.",
      ),
    );

    const building = conversation.turns.find((turn) =>
      toolCallsOf("switchWorkspace", turn).some(
        (call) =>
          (toolOutput(call) as { status?: unknown } | undefined)?.status ===
          "building",
      ),
    );
    expect(
      building,
      "No building switch: this run does not test the wait",
    ).toBeDefined();
    expect(toolCallsOf("switchWorkspace", building!)).toHaveLength(1);
    expect(
      toolCallsOf("bash", building!).map(
        (call) => (call.input as { command?: unknown } | undefined)?.command,
      ),
    ).not.toContainEqual(expect.stringMatching(/\bsleep\b/));
  });
});

function bashClones(conversation: { turns: Array<{ toolCalls: ToolCall[] }> }) {
  return toolCallsOf("bash", ...conversation.turns).filter((call) =>
    /\bclone\b/.test(
      String((call.input as { command?: unknown } | undefined)?.command),
    ),
  );
}
