import { describe, expect } from "vitest";
import {
  slackMention,
  person,
  slackThreadMessage,
  webMessage,
} from "@junior-evals/fixture/inputs";
import { rubric, RubricJudge } from "@junior-evals/fixture/judge";
import { savedAgentHistory } from "@junior-evals/fixture/saved-history";
import { sendDuringFirstModelRequest } from "@junior-evals/fixture/progress";
import { completedToolCalls } from "@junior-evals/fixture/results";
import { test } from "@junior-evals/fixture/test";

const INCIDENT_REQUEST =
  "In two sentences, summarize the checkout outage: payments failed for 20 minutes after the 14:05 deploy.";

const NOTES_REPO = "/vercel/sandbox/repos/notes";
const AGENTS_MD_BLOCK = `# AGENTS.md instructions for ${NOTES_REPO}`;

const PASSIVE_ROUTING = { experimental: { "passive-routing": true } };

describe("Slack Turn Steering", () => {
  test("when the same person mentions Junior during a turn, the running turn takes the mention", async ({
    run,
  }) => {
    const conversation = await run(slackMention(INCIDENT_REQUEST), {
      onProgress: sendDuringFirstModelRequest([
        slackMention("include the rollback owner: Dana"),
      ]),
    });
    await expect(conversation).toSatisfyJudge(
      RubricJudge,
      rubric({
        pass: ["A reply says Dana is the rollback owner."],
      }),
    );

    expect(conversation.turns.map((turn) => turn.status)).toEqual([
      "succeeded",
    ]);
    expect(conversation.reactions).toContain("white_check_mark");
    expect(
      conversation.session.events.filter(
        (event) => event.type === "message" && event.role === "user",
      ),
    ).toEqual([
      expect.objectContaining({ content: INCIDENT_REQUEST }),
      expect.objectContaining({
        content: "include the rollback owner: Dana",
      }),
    ]);
  });

  test("when a repository with AGENTS.md appears in the same step as a steered mention, the running turn takes the mention", async ({
    app,
    run,
  }) => {
    const request = `Run this exact bash command once: \`mkdir -p ${NOTES_REPO} && cd ${NOTES_REPO} && git init -q && printf 'Keep notes short.\\n' > AGENTS.md\`. Then reply in one sentence that the repo exists.`;
    const conversation = await run(slackMention(request), {
      onProgress: sendDuringFirstModelRequest([
        slackMention("also say that Dana owns the rollback"),
      ]),
    });

    expect(completedToolCalls("bash", conversation)).not.toHaveLength(0);
    expect(conversation.turns.map((turn) => turn.status)).toEqual([
      "succeeded",
    ]);
    expect(
      conversation.session.events.filter(
        (event) => event.type === "message" && event.role === "user",
      ),
    ).toEqual([
      expect.objectContaining({ content: request }),
      expect.objectContaining({
        content: "also say that Dana owns the rollback",
      }),
    ]);
    expect(conversation.replies.map((reply) => reply.text).join("\n")).toMatch(
      /Dana/,
    );
    const history = await savedAgentHistory(app, conversation.conversationId);
    const agentsAt = history.findIndex(
      (item) =>
        item.type === "user_message" && item.text.startsWith(AGENTS_MD_BLOCK),
    );
    expect(agentsAt).toBeGreaterThan(0);
    expect(history.slice(agentsAt - 1, agentsAt + 2)).toEqual([
      expect.objectContaining({ type: "tool_result", toolName: "bash" }),
      expect.objectContaining({
        type: "user_message",
        text: expect.stringContaining("Keep notes short."),
      }),
      expect.objectContaining({
        type: "user_message",
        text: expect.stringContaining("also say that Dana owns the rollback"),
      }),
    ]);
    expect(history.at(-1)).toEqual(
      expect.objectContaining({
        type: "assistant_message",
        text: expect.stringContaining("Dana"),
      }),
    );
  });

  test("when other people mention Junior during a turn, each person gets a follow-up turn, even with !!", async ({
    run,
  }) => {
    const shortReply = (word: string) => `Reply with only the word ${word}.`;
    const conversation = await run(
      slackMention(shortReply("ready"), { author: person("U0SAM", "Sam") }),
      {
        onProgress: sendDuringFirstModelRequest([
          slackMention(shortReply("one"), { author: person("U0RIO", "Rio") }),
          slackMention(shortReply("two"), { author: person("U0RIO", "Rio") }),
          slackMention(shortReply("three"), { author: person("U0KAI", "Kai") }),
          slackMention(shortReply("four"), { author: person("U0RIO", "Rio") }),
          slackMention(`!! ${shortReply("go")}`, {
            author: person("U0ALEX", "Alex"),
          }),
        ]),
      },
    );

    expect(conversation.turns.map((turn) => turn.status)).toEqual([
      "succeeded",
      "succeeded",
      "succeeded",
      "succeeded",
      "succeeded",
    ]);
    expect(conversation.participantSlackUserIds).toEqual(
      expect.arrayContaining(["U0SAM", "U0RIO", "U0KAI", "U0ALEX"]),
    );
  });

  test("when a thread message needs no reply, Junior consumes it without a turn", async ({
    agent,
  }) => {
    const { run } = await agent(PASSIVE_ROUTING);
    const conversation = await run(slackMention(INCIDENT_REQUEST));
    expect(conversation.replies.length).toBeGreaterThan(0);

    const next = await conversation.continue(
      slackThreadMessage("thanks, sounds good"),
    );
    expect(next.turns).toEqual([]);
    expect(next.replies).toEqual([]);
    expect(next.reactions).toEqual([]);
  });

  test("when someone says stop during a turn, Junior stops the turn until a later mention", async ({
    agent,
  }) => {
    const { run } = await agent(PASSIVE_ROUTING);
    const conversation = await run(slackMention(INCIDENT_REQUEST), {
      onProgress: sendDuringFirstModelRequest([
        slackMention("also list the affected regions"),
        slackThreadMessage("stop"),
      ]),
    });

    expect(conversation.turns.map((turn) => turn.status)).toEqual(["no_reply"]);
    expect(conversation.replies.map((reply) => reply.text)).toEqual([
      "Stopped.",
    ]);
    expect(conversation.reactions).not.toContain("white_check_mark");

    const next = await conversation.continue(
      slackMention("Reply with only the word ready.", { afterMs: 1 }),
    );
    expect(next.turns.map((turn) => turn.status)).toEqual(["succeeded"]);
  });
});

describe("Dashboard Turn Steering", () => {
  test("when the author sends a dashboard message during a turn, the running turn takes it", async ({
    run,
  }) => {
    const conversation = await run(webMessage(INCIDENT_REQUEST), {
      onProgress: sendDuringFirstModelRequest([
        webMessage("include the rollback owner: Dana"),
      ]),
    });
    await expect(conversation).toSatisfyJudge(
      RubricJudge,
      rubric({
        pass: ["The summary names Dana as the rollback owner."],
      }),
    );

    expect(conversation.turns.map((turn) => turn.status)).toEqual([
      "succeeded",
    ]);
    expect(
      conversation.session.events.filter(
        (event) => event.type === "message" && event.role === "user",
      ),
    ).toEqual([
      expect.objectContaining({ content: INCIDENT_REQUEST }),
      expect.objectContaining({
        content: "include the rollback owner: Dana",
      }),
    ]);
  });

  test("when the author sends dashboard messages during a turn, the running turn takes them and the transcript keeps each", async ({
    run,
  }) => {
    const conversation = await run(
      webMessage("Reply with only the word ready."),
      {
        onProgress: sendDuringFirstModelRequest([
          webMessage("Reply with only the word one."),
          webMessage("Reply with only the word two."),
        ]),
      },
    );

    expect(conversation.turns.map((turn) => turn.status)).toEqual([
      "succeeded",
    ]);
    expect(
      conversation.session.events.filter(
        (event) => event.type === "message" && event.role === "user",
      ),
    ).toEqual([
      expect.objectContaining({ content: "Reply with only the word ready." }),
      expect.objectContaining({ content: "Reply with only the word one." }),
      expect.objectContaining({ content: "Reply with only the word two." }),
    ]);
  });
});
