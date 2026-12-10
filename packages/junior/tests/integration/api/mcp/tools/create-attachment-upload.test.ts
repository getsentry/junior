import { describe, expect, it } from "vitest";
import { createConversationWorkQueueTestAdapter } from "../../../../fixtures/conversation-work";
import {
  connectMcpTools,
  MCP_TEST_VIEWER,
} from "../../../../fixtures/mcp-http";
import { useS3AttachmentStorage } from "../../../../fixtures/s3-attachment-storage";

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aU1sAAAAASUVORK5CYII=",
  "base64",
);

type Upload = {
  target: { headers: Record<string, string>; method: string; url: string };
  uploadId: string;
};

/** Write the file bytes to storage the way an MCP client does. */
async function writeUpload({ target }: Upload): Promise<number> {
  const response = await fetch(target.url, {
    body: new Uint8Array(png),
    headers: target.headers,
    method: target.method,
  });
  await response.arrayBuffer();
  return response.status;
}

describe("createAttachmentUpload MCP tool", () => {
  it("attaches uploaded files to a new Conversation and a reply", async () => {
    await useS3AttachmentStorage();
    const call = await connectMcpTools(MCP_TEST_VIEWER, "", {
      conversationWorkQueue: () => createConversationWorkQueueTestAdapter(),
    });
    const file = {
      bytes: png.byteLength,
      contentType: "image/png",
      filename: "pasted.png",
    };
    const reserve = async (args: Record<string, unknown>) =>
      (await call("createAttachmentUpload", { ...file, ...args }))
        .structuredContent as Upload;

    const first = await reserve({ idempotencyKey: "new-with-image" });
    expect(await writeUpload(first)).toBe(200);
    const created = await call("createConversation", {
      idempotencyKey: "new-with-image",
      message: "",
      uploadIds: [first.uploadId],
    });
    const { conversationId } = created.structuredContent as {
      conversationId: string;
    };
    const reply = await reserve({
      conversationId,
      idempotencyKey: "reply-with-image",
    });
    expect(await writeUpload(reply)).toBe(200);
    const sent = await call("sendMessage", {
      conversationId,
      idempotencyKey: "reply-with-image",
      message: "Same error again",
      uploadIds: [reply.uploadId],
    });
    const withoutKey = await call("sendMessage", {
      conversationId,
      message: "",
      uploadIds: [reply.uploadId],
    });
    const empty = await call("sendMessage", { conversationId, message: " " });

    const attachments = [file];
    expect(created.structuredContent).toMatchObject({
      pendingMessages: [{ attachments, text: "" }],
      status: "accepted",
    });
    expect(sent.structuredContent).toMatchObject({
      pendingMessages: [
        { attachments, text: "" },
        { attachments, text: "Same error again" },
      ],
      status: "accepted",
    });
    expect(withoutKey).toMatchObject({
      content: [
        { text: "Pass the `idempotencyKey` that reserved the uploads." },
      ],
      isError: true,
    });
    expect(empty).toMatchObject({
      content: [{ text: "Add a message or a file." }],
      isError: true,
    });
  });

  it("refuses when storage cannot sign the write", async () => {
    const call = await connectMcpTools(MCP_TEST_VIEWER);

    const result = await call("createAttachmentUpload", {
      bytes: png.byteLength,
      contentType: "image/png",
      filename: "pasted.png",
      idempotencyKey: "memory-storage",
    });

    expect(result).toMatchObject({
      content: [{ text: "This server cannot take files over MCP." }],
      isError: true,
    });
  });
});
