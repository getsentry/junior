import type { PluginMcp, PluginMcpToolResult } from "@sentry/junior-plugin-api";
import { bindPluginTool } from "@sentry/junior-testing/plugin-tool";
import { describe, expect, it, vi } from "vitest";
import { hexPlugin } from "../src";
import type { hexGetThreadTool } from "../src/tools/get-thread";
import type { hexRunQueryTool } from "../src/tools/run-query";

const THREAD_ID = "01a25b1b-76c7-725e-ba9f-c5da7bcf6a0f";
const THREAD_URL = `https://app.hex.tech/0198a057/thread/${THREAD_ID}`;

function text(...parts: string[]): PluginMcpToolResult {
  return {
    status: "success",
    content: parts.map((part) => ({ type: "text" as const, text: part })),
  };
}

const created = text(
  `Successfully started a new thread in Hex. You should tell the user that they can open ${THREAD_URL}.`,
);

function thread(status: string, ...messages: string[]): PluginMcpToolResult {
  return text(
    `This is the Hex Thread for the thread ID ${THREAD_ID}. Status: ${status}. You MUST call \`get_thread\` again. Open ${THREAD_URL} or [Open Thread in Hex](${THREAD_URL}).`,
    ...messages,
  );
}

function fixture(...results: PluginMcpToolResult[]) {
  const callTool = vi.fn<PluginMcp["callTool"]>();
  for (const result of results) callTool.mockResolvedValueOnce(result);
  const mcp: PluginMcp = { callTool, prepare: async () => "ready" };
  const tools = hexPlugin().hooks!.tools!();
  const ctx = { mcp } as never;
  return {
    callTool,
    getThread: bindPluginTool(
      tools["getThread"] as typeof hexGetThreadTool,
      ctx,
    ),
    runQuery: bindPluginTool(tools["runQuery"] as typeof hexRunQueryTool, ctx),
  };
}

describe("hex runQuery", () => {
  it("starts a thread with the structured-output request and polls until it is idle", async () => {
    const { callTool, runQuery } = fixture(
      created,
      thread("RUNNING", "[agent]: Looking."),
      thread("IDLE", "[user]: Count orgs.", "[agent]: | orgs |\n| 3 |"),
    );

    await expect(
      runQuery.execute({ prompt: "Count orgs." }, { toolCallId: "call-1" }),
    ).resolves.toEqual({
      status: "complete",
      thread_id: THREAD_ID,
      url: THREAD_URL,
      raw: "[user]: Count orgs.\n\n[agent]: | orgs |\n| 3 |",
    });
    expect(callTool.mock.calls.map(([call]) => call)).toEqual([
      {
        name: "create_thread",
        arguments: {
          prompt:
            "Count orgs.\n\nReturn results in a structured list or table.",
        },
      },
      { name: "get_thread", arguments: { id: THREAD_ID } },
      { name: "get_thread", arguments: { id: THREAD_ID } },
    ]);
  });

  it("asks a follow-up in an earlier thread", async () => {
    const { callTool, runQuery } = fixture(
      text("Successfully continued the thread."),
      thread("IDLE", "[agent]: Done."),
    );

    await expect(
      runQuery.execute(
        { prompt: "Split by region.", thread_id: THREAD_ID },
        { toolCallId: "call-1" },
      ),
    ).resolves.toMatchObject({ status: "complete", raw: "[agent]: Done." });
    expect(callTool.mock.calls[0]?.[0]).toEqual({
      name: "continue_thread",
      arguments: {
        id: THREAD_ID,
        prompt:
          "Split by region.\n\nReturn results in a structured list or table.",
      },
    });
  });

  it("reports a failed thread", async () => {
    const { runQuery } = fixture(created, thread("ERROR", "[agent]: Failed."));

    await expect(
      runQuery.execute({ prompt: "Count orgs." }, { toolCallId: "call-1" }),
    ).resolves.toMatchObject({ status: "error", raw: "[agent]: Failed." });
  });

  it("returns Hex's text when its new-thread reply has no thread link", async () => {
    const { callTool, runQuery } = fixture(text("Something went sideways."));

    await expect(
      runQuery.execute({ prompt: "Count orgs." }, { toolCallId: "call-1" }),
    ).resolves.toEqual({ status: "error", raw: "Something went sideways." });
    expect(callTool).toHaveBeenCalledTimes(1);
  });

  it("returns Hex's text when a thread reply has no status", async () => {
    const { runQuery } = fixture(
      created,
      text("This thread is unavailable.", "[agent]: Partial."),
    );

    await expect(
      runQuery.execute({ prompt: "Count orgs." }, { toolCallId: "call-1" }),
    ).resolves.toEqual({
      status: "error",
      thread_id: THREAD_ID,
      raw: "This thread is unavailable.\n\n[agent]: Partial.",
    });
  });

  it("stops after 10 polls of a running thread", async () => {
    const { callTool, runQuery } = fixture(
      created,
      ...Array.from({ length: 11 }, () => thread("RUNNING")),
    );

    await expect(
      runQuery.execute({ prompt: "Count orgs." }, { toolCallId: "call-1" }),
    ).resolves.toEqual({
      status: "timeout",
      thread_id: THREAD_ID,
      url: THREAD_URL,
      raw: "Hex query did not complete after 10 polling attempts.",
    });
    expect(callTool).toHaveBeenCalledTimes(11);
  });

  it("stops polling when the host ends the tool call", async () => {
    const controller = new AbortController();
    const { callTool, runQuery } = fixture(created);
    callTool.mockImplementationOnce(async () => {
      controller.abort();
      return thread("RUNNING");
    });

    await expect(
      runQuery.execute(
        { prompt: "Count orgs." },
        { toolCallId: "call-1", signal: controller.signal },
      ),
    ).resolves.toMatchObject({
      status: "timeout",
      raw: "Hex query did not complete before this tool call ran out of time.",
    });
    expect(callTool).toHaveBeenCalledTimes(2);
  });

  it("returns Hex rejections as repairable errors", async () => {
    const { runQuery } = fixture({
      status: "error",
      message: "Thread is still running.",
    });

    await expect(
      runQuery.execute(
        { prompt: "Split by region.", thread_id: THREAD_ID },
        { toolCallId: "call-1" },
      ),
    ).rejects.toThrow("Hex continue_thread failed: Thread is still running.");
  });
});

describe("hex getThread", () => {
  it("reads a finished thread from its link in one call", async () => {
    const { callTool, getThread } = fixture(
      thread("IDLE", "[user]: Count orgs.", "[agent]: | orgs |\n| 3 |"),
    );

    await expect(
      getThread.execute(
        { thread: `${THREAD_URL}?view=notebook` },
        { toolCallId: "call-1" },
      ),
    ).resolves.toEqual({
      status: "complete",
      thread_id: THREAD_ID,
      url: THREAD_URL,
      raw: "[user]: Count orgs.\n\n[agent]: | orgs |\n| 3 |",
    });
    expect(callTool.mock.calls.map(([call]) => call)).toEqual([
      { name: "get_thread", arguments: { id: THREAD_ID } },
    ]);
  });

  it("reports a thread that is still running without waiting", async () => {
    const { callTool, getThread } = fixture(
      thread("RUNNING", "[agent]: Looking."),
    );

    await expect(
      getThread.execute({ thread: THREAD_ID }, { toolCallId: "call-1" }),
    ).resolves.toEqual({
      status: "running",
      thread_id: THREAD_ID,
      url: THREAD_URL,
      raw: "[agent]: Looking.",
    });
    expect(callTool).toHaveBeenCalledTimes(1);
  });

  it("rejects a link that is not a Hex thread", async () => {
    const { callTool, getThread } = fixture();

    await expect(
      getThread.execute(
        { thread: "https://app.hex.tech/0198a057/app/abc" },
        { toolCallId: "call-1" },
      ),
    ).rejects.toThrow("not a Hex thread link");
    expect(callTool).not.toHaveBeenCalled();
  });
});
