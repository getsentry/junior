import { bypass, http, HttpResponse, passthrough } from "msw";
import { onTestFinished } from "vitest";
import { CODEMODE_TOOL_NAME } from "@/chat/tool-support/codemode-result";
import { mswServer } from "@junior-tests/msw/server";
import { answerGuardianReview, resetGuardianReviews } from "./guardian";
import { answerWebSearch } from "./web";

const GATEWAY_MESSAGES_URL = "https://ai-gateway.vercel.sh/v1/messages";
const GATEWAY_IMAGE_MODEL_URL =
  "https://ai-gateway.vercel.sh/v4/ai/image-model";
const STUB_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=";

let generatedImageBase64 = STUB_PNG_BASE64;

export function mockGeneratedImage(png: Buffer): void {
  generatedImageBase64 = png.toString("base64");
  onTestFinished(() => {
    generatedImageBase64 = STUB_PNG_BASE64;
  });
}

let modelRejections: string[] = [];

function rejectNextAgentRequest(message: string): void {
  modelRejections.push(message);
  onTestFinished(() => {
    modelRejections = [];
  });
}

export function rejectNextModelRequest(): void {
  rejectNextAgentRequest(
    "Invalid prompt: your prompt was flagged as potentially violating our usage policy.",
  );
}

export function rejectNextModelRequestAsTooLong(): void {
  rejectNextAgentRequest("prompt is too long: 213462 tokens > 200000 maximum");
}

export type GatewayProgress =
  | { type: "model_request" }
  | { type: "tool_request"; name: string; args: unknown };

export function requestsTool(
  request: Extract<GatewayProgress, { type: "tool_request" }>,
  name: string,
): boolean {
  if (request.name === name) return true;
  const code = (request.args as { code?: unknown } | undefined)?.code;
  return (
    request.name === CODEMODE_TOOL_NAME &&
    typeof code === "string" &&
    code.includes(`tools.${name}(`)
  );
}

export interface GatewayObserver {
  requestCounts(): Record<string, number>;
  setProgressHook(
    hook: ((progress: GatewayProgress) => Promise<void>) | undefined,
  ): void;
}

interface ToolUseBlock {
  json: string;
  name: string;
}

function toolRequests(body: string): Array<{ name: string; args: unknown }> {
  const blocks = new Map<number, ToolUseBlock>();
  const requests: Array<{ name: string; args: unknown }> = [];
  for (const frame of body.split("\n\n")) {
    const data = frame
      .split("\n")
      .find((line) => line.startsWith("data:"))
      ?.slice("data:".length)
      .trim();
    if (!data) continue;
    let event: {
      content_block?: { name?: string; type?: string };
      delta?: { partial_json?: string; type?: string };
      index?: number;
      type?: string;
    };
    try {
      event = JSON.parse(data);
    } catch {
      continue;
    }
    const index = event.index ?? -1;
    if (
      event.type === "content_block_start" &&
      event.content_block?.type === "tool_use"
    ) {
      blocks.set(index, { json: "", name: event.content_block.name ?? "" });
    } else if (
      event.type === "content_block_delta" &&
      event.delta?.type === "input_json_delta"
    ) {
      const block = blocks.get(index);
      if (block) block.json += event.delta.partial_json ?? "";
    } else if (event.type === "content_block_stop") {
      const block = blocks.get(index);
      if (!block) continue;
      blocks.delete(index);
      requests.push({
        name: block.name,
        args: block.json ? JSON.parse(block.json) : {},
      });
    }
  }
  return requests;
}

export function installGatewayObserver(): GatewayObserver {
  const counts: Record<string, number> = {};
  let progressHook: ((progress: GatewayProgress) => Promise<void>) | undefined;
  resetGuardianReviews();

  mswServer.use(
    http.all("https://ai-gateway.vercel.sh/*", async ({ request }) => {
      const endpoint = new URL(request.url).pathname;
      counts[endpoint] = (counts[endpoint] ?? 0) + 1;
      const searchResponse = await answerWebSearch(request);
      if (searchResponse) return searchResponse;
      const guardianResponse = await answerGuardianReview(request);
      if (guardianResponse) return guardianResponse;
      if (request.url === GATEWAY_IMAGE_MODEL_URL) {
        return HttpResponse.json({ images: [generatedImageBase64] });
      }
      const hook = progressHook;
      if (
        (!hook && modelRejections.length === 0) ||
        !request.url.startsWith(GATEWAY_MESSAGES_URL)
      ) {
        return passthrough();
      }
      const payload = (await request.clone().json()) as { tools?: unknown[] };
      if (!payload.tools?.length) {
        return passthrough();
      }
      const rejection = modelRejections.shift();
      if (rejection) {
        return HttpResponse.json(
          {
            type: "error",
            error: { type: "invalid_request_error", message: rejection },
          },
          { status: 400 },
        );
      }
      if (!hook) return passthrough();
      await hook({ type: "model_request" });
      let response: Response;
      try {
        response = await fetch(bypass(request));
      } catch (error) {
        if (request.signal.aborted) return Response.error();
        throw error;
      }
      const body = await response.text();
      if (response.ok) {
        for (const toolRequest of toolRequests(body)) {
          // oxlint-disable-next-line no-await-in-loop -- The hook sees tool requests in order.
          await hook({ type: "tool_request", ...toolRequest });
        }
      }
      const headers = new Headers(response.headers);
      headers.delete("content-encoding");
      headers.delete("content-length");
      return new Response(body, {
        headers,
        status: response.status,
        statusText: response.statusText,
      });
    }),
  );

  return {
    requestCounts: () => ({ ...counts }),
    setProgressHook(hook) {
      progressHook = hook;
    },
  };
}
