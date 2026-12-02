// A core Turn gives the model the stored files of a web input as main's
// worker does: an image inline, and any other file main's loadAttachment
// note, after the input's text in the same message. Main's image cap spans
// all the inputs of a step.
import { onTestFinished, describe, expect, it } from "vitest";
import { createMemoryAttachmentStorage } from "@/chat/attachments/memory";
import { MAX_MODEL_ATTACHMENTS } from "@/chat/attachments/model-input";
import { storeAttachment } from "@/chat/attachments/store";
import { modelCalls, setModelReplies } from "../fixtures/ai-emulator";
import { useAppContext } from "../fixtures/app-context";
import { createAssistantMessage } from "../fixtures/model-stream";
import { createTurnHarness } from "../fixtures/turn-harness";

const testApp = useAppContext();

// A 1x1 PNG.
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

describe("core Turn input files", () => {
  it("gives a web input's stored image inline and its stored PDF main's note", async () => {
    const storage = createMemoryAttachmentStorage();
    const harness = await createTurnHarness(testApp(), {
      attachmentStorage: storage,
    });
    onTestFinished(() => harness.close());
    const store = (filename: string, mimeType: string, data: Buffer) =>
      storeAttachment({
        conversationId: harness.conversationId,
        db: testApp().sql,
        file: { data, filename, mimeType },
        storage,
      });
    const image = await store("chart.png", "image/png", PNG);
    const pdf = await store(
      "incident.pdf",
      "application/pdf",
      Buffer.from("%PDF"),
    );
    await setModelReplies([
      createAssistantMessage({ type: "text", text: "A chart and a report." }),
    ]);

    await harness.send({
      text: "",
      storedAttachments: [
        {
          id: image.id,
          filename: "chart.png",
          contentType: "image/png",
          bytes: PNG.length,
        },
        {
          id: pdf.id,
          filename: "incident.pdf",
          contentType: "application/pdf",
          bytes: 4,
        },
      ],
    });
    await harness.runUntilIdle();

    const [call] = await modelCalls();
    const parts = call!.messages.at(-1)!.parts;
    expect(parts).toContainEqual(
      expect.objectContaining({ type: "file", mediaType: "image/png" }),
    );
    expect(parts.map(({ text }) => text ?? "").join("\n")).toContain(
      `attachment_id: ${pdf.id}`,
    );
  });
  it("caps inline images across the inputs of a step, as main caps a Turn's batch", async () => {
    const storage = createMemoryAttachmentStorage();
    const harness = await createTurnHarness(testApp(), {
      attachmentStorage: storage,
    });
    onTestFinished(() => harness.close());
    const upload = async (filename: string) => {
      const data = Buffer.concat([PNG, Buffer.from(filename)]);
      const stored = await storeAttachment({
        conversationId: harness.conversationId,
        db: testApp().sql,
        file: { data, filename, mimeType: "image/png" },
        storage,
      });
      return {
        id: stored.id,
        filename,
        contentType: "image/png",
        bytes: data.length,
      };
    };
    const [one, two, three, four] = await Promise.all(
      ["one.png", "two.png", "three.png", "four.png"].map(upload),
    );
    await setModelReplies([
      createAssistantMessage({ type: "text", text: "Four charts." }),
    ]);

    const first = await harness.append({
      text: "two charts",
      storedAttachments: [one!, two!],
    });
    const second = await harness.append({
      text: "two more",
      storedAttachments: [three!, four!],
    });
    await harness.runUntilIdle();

    await expect(harness.inputTurn(second)).resolves.toBe(
      await harness.inputTurn(first),
    );
    const [call] = await modelCalls();
    const parts = call!.messages.slice(-2).flatMap((message) => message.parts);
    expect(parts.filter(({ type }) => type === "file")).toHaveLength(
      MAX_MODEL_ATTACHMENTS,
    );
    expect(parts.map(({ text }) => text ?? "").join("\n")).toContain(
      `attachment_id: ${four!.id}`,
    );
  });
});
