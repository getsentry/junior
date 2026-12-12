import { describe, expect, it } from "vitest";
import { resolveViewerUser } from "@/chat/plugins/viewer";
import { createAttachmentUploadForViewer } from "@/threads/attachment-uploads";
import { createThreadWorkQueueTestAdapter } from "../../../../fixtures/thread-work";
import {
  callMcpTool,
  connectMcpClient,
  createMcpTestApp,
  MCP_TEST_ALLOWED_DOMAINS,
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

/** Write the file bytes to storage the way the iOS app does. */
async function writeUpload({ target }: Upload): Promise<number> {
  const response = await fetch(target.url, {
    body: new Uint8Array(png),
    headers: target.headers,
    method: target.method,
  });
  await response.arrayBuffer();
  return response.status;
}

describe("MCP message uploads", () => {
  it("attaches files that the REST API reserved to a new Conversation and a reply", async () => {
    await useS3AttachmentStorage();
    const { app, context } = await createMcpTestApp({
      allowedDomains: MCP_TEST_ALLOWED_DOMAINS,
      conversationWorkQueue: () => createThreadWorkQueueTestAdapter(),
    });
    const token = await connectMcpClient(app, MCP_TEST_VIEWER);
    const call = (name: string, args: Record<string, unknown>) =>
      callMcpTool(app, token, name, args);
    const viewer = await resolveViewerUser(context, MCP_TEST_VIEWER);
    const file = {
      bytes: png.byteLength,
      contentType: "image/png",
      filename: "pasted.png",
    };
    // `POST /api/attachment-uploads` runs this for the app's session.
    const reserve = async (args: {
      threadId?: string;
      idempotencyKey: string;
    }): Promise<Upload> =>
      await createAttachmentUploadForViewer(
        context,
        viewer!,
        { ...file, ...args },
        context.attachmentStorage,
      );

    const first = await reserve({ idempotencyKey: "new-with-image" });
    expect(await writeUpload(first)).toBe(200);
    const created = await call("createThread", {
      idempotencyKey: "new-with-image",
      message: "",
      uploadIds: [first.uploadId],
    });
    const { threadId } = created.structuredContent as {
      threadId: string;
    };
    const reply = await reserve({
      threadId,
      idempotencyKey: "reply-with-image",
    });
    expect(await writeUpload(reply)).toBe(200);
    const sent = await call("sendMessage", {
      threadId,
      idempotencyKey: "reply-with-image",
      message: "Same error again",
      uploadIds: [reply.uploadId],
    });
    const withoutKey = await call("sendMessage", {
      threadId,
      message: "",
      uploadIds: [reply.uploadId],
    });
    const empty = await call("sendMessage", { threadId, message: " " });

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
});
