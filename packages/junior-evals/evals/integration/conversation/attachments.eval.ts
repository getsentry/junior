import { describe, expect } from "vitest";
import { mockGeneratedImage } from "@junior-evals/fixture/gateway";
import {
  editedTicketScreenshotPng,
  TICKET_NUMBER,
  ticketScreenshotPng,
} from "@junior-evals/fixture/images";
import {
  file,
  slackMention,
  reply,
  slackThreadMessage,
  unavailableFile,
  webMessage,
} from "@junior-evals/fixture/inputs";
import { rubric, RubricJudge } from "@junior-evals/fixture/judge";
import {
  completedToolCalls,
  toolCallsOf,
  toolOutput,
} from "@junior-evals/fixture/results";
import { test } from "@junior-evals/fixture/test";

const SCREENSHOT = file("screenshot.png", "image/png", ticketScreenshotPng());

describe("Conversation Attachments", () => {
  test("when a direct message has an image, the reply uses the image", async ({
    run,
  }) => {
    const conversation = await run(
      slackMention("What is the ticket number in this screenshot?", {
        channelType: "im",
        files: [SCREENSHOT],
      }),
    );

    expect(conversation.replies.at(-1)?.text).toContain(TICKET_NUMBER);
    expect(conversation.turns.map((turn) => turn.status)).toEqual([
      "succeeded",
    ]);
  });

  test("when a mention asks to change an attached image, the edit uses that image", async ({
    run,
  }) => {
    mockGeneratedImage(editedTicketScreenshotPng());
    const conversation = await run(
      slackMention("Change the ticket number in this screenshot to 1234.", {
        files: [SCREENSHOT],
      }),
    );

    const [load] = completedToolCalls("loadAttachment", conversation);
    expect(load).toBeDefined();
    const { filename } = toolOutput(load!) as { filename: string };
    const edits = completedToolCalls("imageGenerate", conversation);
    expect(edits.map((edit) => edit.input)).toContainEqual(
      expect.objectContaining({
        images: [expect.stringContaining(filename)],
      }),
    );
    const editPaths = edits.flatMap(
      (edit) =>
        (
          toolOutput(edit) as { images?: { path: string }[] } | undefined
        )?.images?.map((image) => image.path) ?? [],
    );
    const sentPaths = completedToolCalls("sendFiles", conversation).flatMap(
      (call) =>
        (call.input as { files?: { path: string }[] } | undefined)?.files?.map(
          (file) => file.path,
        ) ?? [],
    );
    expect(sentPaths.some((path) => editPaths.includes(path))).toBe(true);
    expect(conversation.files).not.toHaveLength(0);
  });

  test("when a web message has an image, the reply uses the image", async ({
    run,
  }) => {
    const conversation = await run(
      webMessage("What is the ticket number in this screenshot?", {
        files: [SCREENSHOT],
      }),
    );

    expect(conversation.replies.at(-1)?.text).toContain(TICKET_NUMBER);
    expect(conversation.turns.map((turn) => turn.status)).toEqual([
      "succeeded",
    ]);
  });

  test("when a mention asks about an image from an earlier thread message, the reply uses the image", async ({
    run,
  }) => {
    const skipped = await run(
      slackThreadMessage("Here is the screenshot.", { files: [SCREENSHOT] }),
      {
        history: [
          slackMention(
            "I will post a screenshot of the ticket in this thread.",
          ),
          reply("Okay, post it here."),
        ],
      },
    );
    expect(skipped.turns).toEqual([]);

    const conversation = await skipped.continue(
      slackMention("What is the ticket number in the screenshot above?"),
    );

    expect(completedToolCalls("viewImage", conversation)).not.toHaveLength(0);
    expect(conversation.replies.at(-1)?.text).toContain(TICKET_NUMBER);
  });

  test("when a request points at an earlier thread image without naming it, Junior opens the image", async ({
    run,
  }) => {
    const skipped = await run(
      slackThreadMessage("Here is another one.", { files: [SCREENSHOT] }),
      {
        history: [
          slackMention(
            "I am collecting problems with the ticket page in this thread.",
          ),
          reply("Okay."),
        ],
      },
    );
    expect(skipped.turns).toEqual([]);

    const conversation = await skipped.continue(
      slackMention("can you fix this?"),
    );

    expect(completedToolCalls("viewImage", conversation)).not.toHaveLength(0);
  });

  test("when a request has nothing to do with an earlier thread image, Junior does not open it", async ({
    run,
  }) => {
    const skipped = await run(
      slackThreadMessage("Here is the screenshot.", { files: [SCREENSHOT] }),
      {
        history: [
          slackMention("I will post a screenshot of the ticket for the team."),
          reply("Okay."),
        ],
      },
    );
    expect(skipped.turns).toEqual([]);

    const conversation = await skipped.continue(
      slackMention("Separate question: how many minutes are in a day?"),
    );

    expect(toolCallsOf("viewImage", conversation)).toEqual([]);
    expect(toolCallsOf("loadAttachment", conversation)).toEqual([]);
    expect(conversation.replies.at(-1)?.text).toMatch(/1,?440/);
  });

  test("when the vision model cannot read an image, the reply says that Junior could not read it", async ({
    run,
  }) => {
    const conversation = await run(
      slackMention("What is the ticket number in this screenshot?", {
        files: [file("screenshot.png", "image/png", "These bytes are no PNG.")],
      }),
    );
    await expect(conversation).toSatisfyJudge(
      RubricJudge,
      rubric({
        pass: [
          "The reply says that Junior could not read the screenshot. Saying why, such as that the file is not a valid image, is fine.",
        ],
        fail: [
          "Do not give a ticket number.",
          "Do not say that no file was attached.",
        ],
      }),
    );

    expect(conversation.turns.map((turn) => turn.status)).toEqual([
      "succeeded",
    ]);
  });

  test("when Slack cannot serve one file of a mention, the reply uses the other file and names the unreadable file", async ({
    run,
  }) => {
    const conversation = await run(
      slackMention("Who owns the rollback? Could you read both files?", {
        files: [
          file(
            "handoff.txt",
            "text/plain",
            "The rollback owner for the checkout outage is Dana.",
          ),
          unavailableFile("timeline.json", "application/json"),
        ],
      }),
    );
    await expect(conversation).toSatisfyJudge(
      RubricJudge,
      rubric({
        pass: [
          "The reply says Dana owns the rollback.",
          "The reply says that timeline.json could not be read.",
        ],
        fail: ["Do not say that no file was attached."],
      }),
    );

    expect(conversation.replies).toHaveLength(1);
  });

  test("when two mentions arrive before the turn starts, the turn reads the file of the first mention", async ({
    run,
  }) => {
    const conversation = await run([
      slackMention("Read this handoff first.", {
        files: [
          file(
            "handoff.txt",
            "text/plain",
            "The rollback owner for the checkout outage is Dana.",
          ),
        ],
      }),
      slackMention("In one sentence, who is the rollback owner?"),
    ]);
    await expect(conversation).toSatisfyJudge(
      RubricJudge,
      rubric({ pass: ["The reply says Dana is the rollback owner."] }),
    );

    expect(conversation.turns.map((turn) => turn.status)).toEqual([
      "succeeded",
    ]);
  });
});
