import {
  PluginToolInputError,
  type PluginMcp,
  type PluginMcpContent,
} from "@sentry/junior-plugin-api";

const STATUS = /Status: (\w+)/;
const URLS = /https:\/\/[^\s()[\]]*[\w/]/g;

export interface ThreadRead {
  status: "complete" | "running" | "error";
  thread_id: string;
  url?: string;
  raw: string;
}

export function threadLink(
  text: string,
): { id: string; url: string } | undefined {
  for (const [match] of text.matchAll(URLS)) {
    if (!URL.canParse(match)) continue;
    const url = new URL(match);
    const segments = url.pathname.split("/");
    const id = segments.at(-1);
    if (segments.at(-2) === "thread" && id) {
      return { id, url: `${url.origin}${url.pathname}` };
    }
  }
  return undefined;
}

export async function callHex(
  mcp: PluginMcp,
  name: string,
  args: Record<string, unknown>,
): Promise<string[]> {
  const result = await mcp.callTool({ name, arguments: args });
  if (result.status === "authorization_pending") {
    throw new PluginToolInputError(
      "Hex sign-in is pending. Call this tool again after the person connects Hex.",
      { reason: "authorization_pending" },
    );
  }
  if (result.status === "error") {
    throw new PluginToolInputError(`Hex ${name} failed: ${result.message}`, {
      reason: "hex_tool_error",
    });
  }
  return result.content.flatMap((part: PluginMcpContent) =>
    part.type === "text" ? [part.text] : [],
  );
}

export async function readThread(
  mcp: PluginMcp,
  threadId: string,
): Promise<ThreadRead> {
  const [header = "", ...messages] = await callHex(mcp, "get_thread", {
    id: threadId,
  });
  const status = STATUS.exec(header)?.[1];
  const url = threadLink(header)?.url;
  const link = url ? { url } : undefined;
  if (!status) {
    return {
      status: "error",
      thread_id: threadId,
      ...link,
      raw: [header, ...messages].join("\n\n"),
    };
  }
  return {
    status:
      status === "IDLE" ? "complete" : status === "ERROR" ? "error" : "running",
    thread_id: threadId,
    ...link,
    raw: messages.join("\n\n"),
  };
}
