import { randomUUID } from "node:crypto";
import { bypass, http, HttpResponse } from "msw";
import { onTestFinished } from "vitest";
import { USER_AGENT } from "@/chat/tool-support/web/constants";
import { mswServer } from "@junior-tests/msw/server";

let mockedPages: Record<string, string> = {};

function pageKey(url: URL): string {
  return `${url.protocol}//${url.host.replace(/^www\./, "")}${url.pathname}${url.search}`;
}

export function mockWebPages(pages: Record<string, string>): void {
  mockedPages = Object.fromEntries(
    Object.entries(pages).map(([url, html]) => [pageKey(new URL(url)), html]),
  );
  onTestFinished(() => {
    mockedPages = {};
  });
}

export function installWebReplay(): void {
  mswServer.use(
    http.get("*", ({ request }) => {
      if (request.headers.get("user-agent") !== USER_AGENT) return undefined;
      const page = mockedPages[pageKey(new URL(request.url))];
      if (page !== undefined) {
        return new Response(page, {
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      }
      return fetch(bypass(request, { redirect: "manual" }));
    }),
  );
}

export interface WebSearchResult {
  excerpt: string;
  title: string;
  url: string;
}

const SEARCH_REQUEST_URL = "https://ai-gateway.vercel.sh/v4/ai/language-model";
const SEARCH_TOOL_ID = "gateway.parallel_search";

type SearchResults = WebSearchResult[] | ((query: string) => WebSearchResult[]);

let searchResults: SearchResults = [];

export function mockWebSearchResults(results: SearchResults): void {
  searchResults = results;
  onTestFinished(() => {
    searchResults = [];
  });
}

export async function answerWebSearch(
  request: Request,
): Promise<Response | undefined> {
  if (request.method !== "POST" || request.url !== SEARCH_REQUEST_URL) {
    return undefined;
  }
  const payload = (await request.clone().json()) as {
    prompt?: Array<{ content?: unknown }>;
    tools?: Array<{
      args?: { maxResults?: number };
      id?: string;
      name?: string;
    }>;
  };
  const tool = payload.tools?.find((entry) => entry.id === SEARCH_TOOL_ID);
  if (!tool) return undefined;
  const query = (payload.prompt ?? [])
    .flatMap((message) =>
      Array.isArray(message.content) ? message.content : [],
    )
    .flatMap((part: { text?: unknown }) =>
      typeof part.text === "string" ? [part.text] : [],
    )
    .join("\n");
  const results =
    typeof searchResults === "function" ? searchResults(query) : searchResults;
  const toolCallId = `call_${randomUUID()}`;
  const tokens = { total: 0, noCache: 0, cacheRead: 0, cacheWrite: 0 };
  return HttpResponse.json({
    content: [
      {
        type: "tool-call",
        toolCallId,
        toolName: tool.name,
        input: "{}",
        providerExecuted: true,
      },
      {
        type: "tool-result",
        toolCallId,
        toolName: tool.name,
        result: {
          results: results
            .slice(0, tool.args?.maxResults)
            .map(({ excerpt, title, url }) => ({
              excerpts: [excerpt],
              title,
              url,
            })),
        },
        providerExecuted: true,
      },
    ],
    finishReason: { unified: "stop" },
    usage: {
      inputTokens: tokens,
      outputTokens: { total: 0, text: 0, reasoning: 0 },
    },
    warnings: [],
  });
}
