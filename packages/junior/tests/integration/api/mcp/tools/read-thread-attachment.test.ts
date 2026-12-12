import { describe, expect, it } from "vitest";
import { storeAttachment } from "@/chat/attachments/store";
import {
  callMcpTool,
  connectMcpClient,
  createMcpTestApp,
  MCP_TEST_ALLOWED_DOMAINS,
  MCP_TEST_OTHER_VIEWER,
  MCP_TEST_VIEWER,
} from "../../../../fixtures/mcp-http";
import { seedMcpThread } from "../../../../fixtures/mcp-tools";
import { useAppContext } from "../../../../fixtures/app-context";

const testApp = useAppContext();

const THREAD_ID = "slack:C123:1700000000.000300";
const OTHER_THREAD_ID = "slack:C123:1700000000.000400";
const MAX_TEXT_BYTES = 512 * 1024;

/**
 * Connect a client with only `conversations:read` and return a function
 * that stores one file in a Thread and one that calls a tool.
 */
async function connectReader() {
  const { app, context } = await createMcpTestApp({
    allowedDomains: MCP_TEST_ALLOWED_DOMAINS,
  });
  const token = await connectMcpClient(
    app,
    MCP_TEST_VIEWER,
    "conversations:read",
  );
  return {
    call: (name: string, args: Record<string, unknown>) =>
      callMcpTool(app, token, name, args),
    store: async (
      conversationId: string,
      file: { data: Buffer; filename: string; mimeType: string },
    ) =>
      (
        await storeAttachment({
          conversationId,
          db: context.sql,
          file,
          storage: context.attachmentStorage,
        })
      ).id,
  };
}

describe("readThreadAttachment MCP tool", () => {
  it("returns the text of a file in the thread", async () => {
    await seedMcpThread(testApp(), {
      conversationId: THREAD_ID,
      email: MCP_TEST_VIEWER,
      title: "Viewer incident",
      visibility: "private",
    });
    const { call, store } = await connectReader();
    const patch = "diff --git a/relay.ts b/relay.ts\n+// fixed ✓\n";
    const attachmentId = await store(THREAD_ID, {
      data: Buffer.from(patch),
      filename: "fix.patch",
      mimeType: "text/x-diff",
    });

    const result = await call("readThreadAttachment", {
      threadId: THREAD_ID,
      attachmentId,
    });

    expect(result.structuredContent).toEqual({ text: patch });
  });

  it("cuts long text at 512 KiB", async () => {
    await seedMcpThread(testApp(), {
      conversationId: THREAD_ID,
      email: MCP_TEST_VIEWER,
      title: "Viewer incident",
    });
    const { call, store } = await connectReader();
    // The cut falls inside the last two-byte character.
    const text = "a".repeat(MAX_TEXT_BYTES - 1) + "é" + "tail";
    const attachmentId = await store(THREAD_ID, {
      data: Buffer.from(text),
      filename: "build.log",
      mimeType: "text/plain",
    });

    const result = await call("readThreadAttachment", {
      threadId: THREAD_ID,
      attachmentId,
    });

    // Compare sizes, so a failure does not print 512 KiB of text.
    const { text: read, ...rest } = (result.structuredContent ?? {}) as {
      text?: string;
    };
    expect(rest).toEqual({ truncated: true });
    expect(read?.length).toBe(MAX_TEXT_BYTES - 1);
    expect(read?.replaceAll("a", "")).toBe("");
  });

  it("refuses a file that is not text", async () => {
    await seedMcpThread(testApp(), {
      conversationId: THREAD_ID,
      email: MCP_TEST_VIEWER,
      title: "Viewer incident",
    });
    const { call, store } = await connectReader();
    const attachmentId = await store(THREAD_ID, {
      data: Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aU1sAAAAASUVORK5CYII=",
        "base64",
      ),
      filename: "chart.png",
      mimeType: "image/png",
    });

    const result = await call("readThreadAttachment", {
      threadId: THREAD_ID,
      attachmentId,
    });

    expect(result).toMatchObject({
      isError: true,
      content: [
        {
          type: "text",
          text: "The file is not text. Open it from the thread's dashboard link.",
        },
      ],
    });
  });

  it("hides files of other people's threads and unknown files", async () => {
    await seedMcpThread(testApp(), {
      conversationId: THREAD_ID,
      email: MCP_TEST_VIEWER,
      title: "Viewer incident",
    });
    await seedMcpThread(testApp(), {
      conversationId: OTHER_THREAD_ID,
      email: MCP_TEST_OTHER_VIEWER,
      title: "Other incident",
    });
    const { call, store } = await connectReader();
    const otherId = await store(OTHER_THREAD_ID, {
      data: Buffer.from("secret"),
      filename: "notes.txt",
      mimeType: "text/plain",
    });

    const hidden = await call("readThreadAttachment", {
      threadId: OTHER_THREAD_ID,
      attachmentId: otherId,
    });
    const elsewhere = await call("readThreadAttachment", {
      threadId: THREAD_ID,
      attachmentId: otherId,
    });

    expect(hidden).toMatchObject({
      isError: true,
      content: [{ type: "text", text: "Thread not found." }],
    });
    expect(elsewhere).toMatchObject({
      isError: true,
      content: [{ type: "text", text: "Attachment not found." }],
    });
  });
});
