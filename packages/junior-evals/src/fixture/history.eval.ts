/**
 * Loaded history must look like the rows a real turn writes, so a test that
 * starts from history exercises the same stored state as production.
 */
import type { AppContext } from "@/app/context";
import { readdirSync, readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { describe, expect } from "vitest";
import { NO_REPLY_TOOL_NAME } from "@/chat/no-reply";
import { slackMention, reply, webMessage, type MessageInput } from "./inputs";
import { isRecordedThread } from "./recorded";
import { test, type Thread, type RunAgent, type TurnStatus } from "./test";

// Ids, timestamps, and model usage differ between any two turns.
const VOLATILE_KEYS = new Set([
  "authorIdentityId",
  "cacheWrite1h",
  "durationMs",
  "id",
  "idempotencyKey",
  "inputMessageIds",
  "messageId",
  "rawStopReason",
  "responseId",
  "slackTs",
  "timestamp",
  "toolCallId",
  "turnId",
  "usage",
]);

function stripVolatile(value: unknown): unknown {
  if (Array.isArray(value)) {
    // Loaded history has no reasoning, and the model may or may not
    // summarize its own, so no thinking part is compared.
    return value
      .filter(
        (part) =>
          !(
            part &&
            typeof part === "object" &&
            "type" in part &&
            part.type === "thinking"
          ),
      )
      .map(stripVolatile);
  }
  if (typeof value === "string") {
    return value.replace(/ slack_ts="[^"]*"/g, "");
  }
  if (!value || typeof value !== "object") return value;
  // The model may give `noReply` a note, which loaded history cannot know.
  // A person's Turn keeps only the call, so its input and output are free
  // text, like a reply.
  const noReplyKeys =
    "name" in value && value.name === NO_REPLY_TOOL_NAME
      ? ["arguments"]
      : "toolName" in value && value.toolName === NO_REPLY_TOOL_NAME
        ? ["content", "details"]
        : [];
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !VOLATILE_KEYS.has(key) && !noReplyKeys.includes(key))
      .map(([key, entry]) => [key, stripVolatile(entry)]),
  );
}

/**
 * Stored rows without volatile fields. A message update folds into its
 * message. Runtime context and capability sections belong to the run, not
 * the history: a Turn after loaded history sends the sections. Model cost
 * events record what a call spent, such as the title, and loaded history
 * spent nothing. Memory recall events record what one run recalled, and
 * loaded history recalled nothing.
 */
async function comparableRows(
  app: AppContext,
  conversationId: string,
): Promise<{ rows: unknown[]; sources: unknown[][] }> {
  const rows = await app.stores.events.loadHistory(conversationId);
  const messages = new Map<string, Record<string, unknown>>();
  // The raw message rows that each folded row came from, for failure output.
  const messageSources = new Map<string, unknown[]>();
  const result: unknown[] = [];
  const sources: unknown[][] = [];
  for (const row of rows) {
    const data = row.data as Record<string, unknown>;
    if (
      data["type"] === "user_message" &&
      (data["provenance"] as { authority?: string } | undefined)?.authority ===
        "context"
    ) {
      continue;
    }
    if (data["type"] === "system_message") continue;
    if (
      data["type"] === "structured_event" &&
      typeof (data["content"] as { costUsd?: unknown } | undefined)?.costUsd ===
        "number"
    ) {
      continue;
    }
    if (
      data["type"] === "structured_event" &&
      data["namespace"] === "memory" &&
      data["name"] === "memories_recalled"
    ) {
      continue;
    }
    if (data["type"] === "message_updated") {
      messageSources.get(String(data["messageId"]))?.push(data);
      Object.assign(messages.get(String(data["messageId"])) ?? {}, {
        ...data,
        type: "message",
      });
      continue;
    }
    const copy = { ...data };
    const source: unknown[] = [data];
    if (data["type"] === "message") {
      messages.set(String(data["messageId"]), copy);
      messageSources.set(String(data["messageId"]), source);
    }
    result.push(copy);
    sources.push(source);
  }
  return {
    rows: result.map(stripVolatile),
    sources: sources.map((source) => source.map(stripVolatile)),
  };
}

async function compareWithRealTurn(
  app: AppContext,
  run: RunAgent,
  input: MessageInput,
  rest: MessageInput,
  status: TurnStatus = "succeeded",
): Promise<void> {
  const real: Thread = await run(input);
  // Any other real turn leaves nothing valid to compare against.
  expect(real.turns.map((turn) => turn.status)).toEqual([status]);
  const replies = real.turns[0]!.replies.map((realReply) =>
    reply(realReply.text),
  );
  const loaded = await run(rest, { history: [input, ...replies] });
  const realHistory = await comparableRows(app, real.conversationId);
  const loadedHistory = await comparableRows(app, loaded.conversationId);
  const realRows = realHistory.rows;
  const loadedPrefix = loadedHistory.rows.slice(0, realRows.length);
  // The eval reporter truncates the deep-equal diff, so the message names the
  // first row that differs in full, with the raw rows that it folds.
  const differing = realRows.findIndex(
    (row, index) => !isDeepStrictEqual(loadedPrefix[index], row),
  );
  expect(
    loadedPrefix,
    differing === -1
      ? undefined
      : [
          `row ${differing}`,
          `real: ${JSON.stringify(realRows[differing])}`,
          `loaded: ${JSON.stringify(loadedPrefix[differing])}`,
          `real sources: ${JSON.stringify(realHistory.sources[differing])}`,
          `loaded sources: ${JSON.stringify(loadedHistory.sources[differing])}`,
        ].join("\n"),
  ).toEqual(realRows);
  const store = app.stores.conversations;
  expect(
    (await store.get({ conversationId: loaded.conversationId }))?.visibility,
  ).toBe(
    (await store.get({ conversationId: real.conversationId }))?.visibility,
  );
}

// Memory extraction runs after a public Turn and adds a row to it. Loaded
// history has no such Turn, so these cases run without extraction, as they
// did before Memory moved into core.
const EXTRACTION_OFF = { memory: { disableExtraction: true } };

describe("loaded history", () => {
  test("matches the rows of a real web turn", async ({ app, agent }) => {
    const { run } = await agent(EXTRACTION_OFF);
    await compareWithRealTurn(
      app,
      run,
      webMessage("Reply with exactly: noted"),
      webMessage("thanks"),
    );
  });

  test("matches the rows of a real Slack turn", async ({ app, agent }) => {
    const { run } = await agent(EXTRACTION_OFF);
    await compareWithRealTurn(
      app,
      run,
      slackMention("Reply with exactly: noted"),
      slackMention("thanks"),
    );
  });

  test("matches the rows of a real Slack turn without a reply", async ({
    app,
    agent,
  }) => {
    const { run } = await agent(EXTRACTION_OFF);
    // Slack ingress escapes markdown, such as the brackets and underscore.
    await compareWithRealTurn(
      app,
      run,
      slackMention(
        "Note for the thread: the [draft] is in launch_notes.md. Do not reply to this and do not react.",
      ),
      slackMention("thanks"),
      "no_reply",
    );
  });

  test("matches the rows of a real Slack direct message turn", async ({
    app,
    run,
  }) => {
    await compareWithRealTurn(
      app,
      run,
      slackMention("Reply with exactly: noted", { channelType: "im" }),
      slackMention("thanks", { channelType: "im" }),
    );
  });
});

const RECORDINGS_DIR = new URL("./recordings/", import.meta.url);

describe("recorded conversations", () => {
  for (const file of readdirSync(RECORDINGS_DIR).filter((name) =>
    name.endsWith(".json"),
  )) {
    test(`continues ${file}`, async ({ run }) => {
      const recording: unknown = JSON.parse(
        readFileSync(new URL(file, RECORDINGS_DIR), "utf8"),
      );
      if (!isRecordedThread(recording)) {
        throw new Error(`${file} is not a recorded conversation`);
      }
      const question = "In one sentence, what did we decide so far?";
      const conversation = await run(
        recording.surface === "slack"
          ? slackMention(question)
          : webMessage(question),
        { history: recording },
      );

      expect(conversation.turns.map((turn) => turn.status)).toEqual([
        "succeeded",
      ]);
      expect(conversation.replies).toHaveLength(1);
    });
  }
});
