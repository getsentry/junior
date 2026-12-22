import { randomBytes } from "node:crypto";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { createMemoryAttachmentStorage } from "@/chat/attachments/memory";
import { storeAttachment } from "@/chat/attachments/store";
import { MAX_IMAGE_BASE64_CHARS } from "@/chat/images/model-fit";
import type { SandboxWorkspace } from "@/chat/sandbox/workspace";
import { slackAttachmentSourceReader } from "@/chat/slack/attachments";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import { createViewImageTool } from "@/chat/tools/sandbox/view-image";
import { useAppContext } from "../../fixtures/app-context";
import { filesInfoOk } from "../../fixtures/slack/factories/api";
import {
  getCapturedSlackFileDownloadCalls,
  queueSlackApiResponse,
  queueSlackPrivateFileDownload,
} from "../../msw/handlers/slack-api";

const testApp = useAppContext();

const THREAD_ID = "slack:C-view-image:1";
const PRIVATE_THREAD_ID = "slack:C-view-image-private:1";
const MIB = 1024 * 1024;
const DOT_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

const noSandbox = (): never => {
  throw new Error("The Sandbox must not start.");
};
const workspace: SandboxWorkspace = {
  readFileToBuffer: noSandbox,
  runCommand: noSandbox,
  writeFiles: noSandbox,
  writeFileStream: noSandbox,
};

async function setup() {
  const db = testApp().sql;
  const storage = createMemoryAttachmentStorage();
  const recordThread = async (
    threadId: string,
    channelId: string,
    visibility: "public" | "private",
  ) =>
    await testApp().stores.threads.recordActivity({
      threadId,
      destination: { channelId, platform: "slack", teamId: "TVIEW" },
      nowMs: 1,
      source: "slack",
      title: "View image conversation",
      visibility,
    });
  await recordThread(THREAD_ID, "CVIEW", "public");
  await recordThread(PRIVATE_THREAD_ID, "CPRIVATE", "private");
  const tool = createViewImageTool(workspace, () => true, undefined, {
    threadId: THREAD_ID,
    db,
    readAttachmentSource: slackAttachmentSourceReader(testApp()),
    storage,
  });
  return {
    store: async (
      file: Parameters<typeof storeAttachment>[0]["file"],
      threadId = THREAD_ID,
    ) => (await storeAttachment({ threadId, db, file, storage })).id,
    view: async (input: {
      attachment_id?: string | null;
      path?: string | null;
    }) => await tool.execute?.(input, {}),
  };
}

const dotContent = {
  content: [
    {
      type: "image",
      data: DOT_PNG.toString("base64"),
      mimeType: "image/png",
    },
  ],
};

describe("viewImage of a stored attachment", () => {
  it("downloads an unopened Slack image once and starts no Sandbox", async () => {
    const { store, view } = await setup();
    const id = await store({
      bytes: DOT_PNG.byteLength,
      deferred: true,
      filename: "dot.png",
      mimeType: "image/png",
      source: { id: "F0DOT", provider: "slack" },
    });
    queueSlackApiResponse("files.info", {
      body: filesInfoOk({
        fileId: "F0DOT",
        size: DOT_PNG.byteLength,
        urlPrivate: "https://files.slack.com/files-pri/T0TEST-F0DOT/dot.png",
      }),
    });
    queueSlackPrivateFileDownload({
      body: new Blob([new Uint8Array(DOT_PNG)]).stream(),
    });

    expect(await view({ attachment_id: id })).toEqual(dotContent);
    expect(await view({ attachment_id: id, path: null })).toEqual(dotContent);
    expect(getCapturedSlackFileDownloadCalls()).toHaveLength(1);
  });

  it("scales an image over 5 MB to fit the model", async () => {
    const { store, view } = await setup();
    const data = await sharp(randomBytes(2000 * 1500 * 3), {
      raw: { width: 2000, height: 1500, channels: 3 },
    })
      .png()
      .toBuffer();
    expect(data.byteLength).toBeGreaterThan(5 * MIB);
    const id = await store({
      data,
      filename: "photo.png",
      mimeType: "image/png",
    });

    const result = await view({ attachment_id: id });

    const image = result?.content.find((part) => part.type === "image");
    expect(image?.data.length).toBeLessThanOrEqual(MAX_IMAGE_BASE64_CHARS);
  });

  it("points to loadAttachment for a file that it cannot show", async () => {
    const { store, view } = await setup();
    const pdf = await store({
      data: Buffer.from("%PDF-1.4"),
      filename: "spec.pdf",
      mimeType: "application/pdf",
    });
    const large = await store({
      bytes: 25 * MIB + 1,
      deferred: true,
      filename: "poster.png",
      mimeType: "image/png",
      source: { id: "F0POSTER", provider: "slack" },
    });
    const broken = await store({
      data: Buffer.concat([DOT_PNG.subarray(0, 16), Buffer.alloc(5 * MIB)]),
      filename: "broken.png",
      mimeType: "image/png",
    });

    await expect(view({ attachment_id: pdf })).rejects.toThrow(
      new ToolInputError(
        "spec.pdf is not PNG, JPEG, GIF, or WebP data. Use loadAttachment to work with the file in the sandbox.",
      ),
    );
    await expect(view({ attachment_id: large })).rejects.toThrow(
      new ToolInputError(
        "poster.png has 26214401 bytes, over the 26214400 byte limit. Use loadAttachment to work with the file in the sandbox.",
      ),
    );
    await expect(view({ attachment_id: broken })).rejects.toThrow(
      new ToolInputError(
        "broken.png could not be scaled. Use loadAttachment to work with the file in the sandbox.",
      ),
    );
    expect(getCapturedSlackFileDownloadCalls()).toEqual([]);
  });

  it("refuses an attachment of a Thread that this one cannot read", async () => {
    const { store, view } = await setup();
    const id = await store(
      { data: DOT_PNG, filename: "dot.png", mimeType: "image/png" },
      PRIVATE_THREAD_ID,
    );

    await expect(view({ attachment_id: id })).rejects.toThrow(
      "Attachment not found.",
    );
  });

  it("needs exactly one of a path and an attachment id", async () => {
    const { view } = await setup();

    for (const input of [{}, { attachment_id: "a", path: "dot.png" }]) {
      await expect(view(input)).rejects.toThrow(
        new ToolInputError("Pass either `path` or `attachment_id`."),
      );
    }
  });
});
