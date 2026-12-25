import type { AssistantMessage } from "@earendil-works/pi-ai";
import { expect } from "vitest";
import type { AppContext } from "@/app/context-types";
import { tracedModelStreamFor } from "@/chat/pi/model-streams";
import { resolveGatewayModel } from "@/chat/pi/gateway-models";
import type { WrapModelSend } from "@/turn-steps/cache-warming";
import { modelClient, type ModelClient } from "@/core/model/client";
import type { PromptLayout } from "@/core/prompt/layout";
import { splitSystemPrompt } from "@/core/prompt/system-messages";
import { startAiEmulator } from "./ai-emulator-server";
import { gatewayModelTelemetry } from "@/turn-steps/model-telemetry";

type ModelReplyEvent =
  | { type: "text"; text: string }
  | { type: "reasoning"; text: string }
  | { type: "object"; value: unknown }
  | {
      type: "tool_call";
      name: string;
      arguments: Record<string, unknown>;
      id?: string;
    }
  | { type: "decision"; answers: Record<string, unknown> };

export type ModelRule = {
  match?: {
    task?: "text" | "decision" | "transcription";
    model?: string;
    stream?: boolean;
    hasToolResult?: boolean;
    textContains?: string;
  };
  times?: number;
  reply?: ModelReplyEvent[];
  finish?: "stop" | "tool_calls" | "length" | "refusal" | "content_filter";
  error?: {
    status: number;
    message: string;
    type?: string;
    headers?: Record<string, string>;
  };
  fault?: { kind: "disconnect"; afterChunks: number };
};

export type ModelCall = {
  model: string;
  stream: boolean;
  status: number;
  fault: string;
  messages: Array<{
    role: string;
    parts: Array<{ type: string; text?: string }>;
  }>;
};

const emulator = await startAiEmulator();

async function control(path: string, init: RequestInit = {}) {
  const response = await fetch(new URL(path, emulator.url), init);
  if (!response.ok) {
    throw new Error(
      `AI emulator ${init.method ?? "GET"} ${path} failed with ${response.status}: ${await response.text()}`,
    );
  }
  return (await response.json()) as unknown;
}

export function emulatedModelClient(
  app: Pick<AppContext, "config" | "state" | "gatewayProviderCopies">,
  wrapSend: WrapModelSend = (send) => send,
): ModelClient {
  return modelClient({
    telemetry: gatewayModelTelemetry(app.config.bot.name),
    apiKey: () => Promise.resolve("test-gateway-key"),
    resolveModel: (id) => {
      const model = resolveGatewayModel(id);
      return {
        ...model,
        baseUrl: emulator.url,

        compat: { ...model.compat, supportsMidConvoSystemMessages: false },
      };
    },
    send: wrapSend(tracedModelStreamFor(app)),
  });
}

export async function setModelRules(rules: ModelRule[]): Promise<void> {
  await control("/_ai/rules", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      rules: rules.map((rule, index) => ({ ...rule, id: `rule-${index}` })),
    }),
  });
}

export async function modelCalls(): Promise<ModelCall[]> {
  return (await control("/_ai/calls")) as ModelCall[];
}

export function systemPromptOf(
  call: ModelCall | undefined,
): string | undefined {
  return call?.messages
    .find((message) => message.role === "system")
    ?.parts.map((part) => part.text ?? "")
    .join("");
}

export function systemBlocksOf(call: ModelCall | undefined): string[] {
  return (
    call?.messages
      .find((message) => message.role === "system")
      ?.parts.map((part) => part.text ?? "") ?? []
  );
}

function splitLayoutPrompt(layout: PromptLayout) {
  return splitSystemPrompt(
    layout.systemPrompt.map((section) => section.text).join("\n\n"),
  );
}

export function threadSystemBlockOf(layout: PromptLayout): string | undefined {
  return splitLayoutPrompt(layout)?.thread;
}

export function expectLayoutPrompt(
  call: ModelCall | undefined,
  layout: PromptLayout,
): void {
  const split = splitLayoutPrompt(layout);
  const [shared, thread] = systemBlocksOf(call);
  expect(`${shared}\n\n`.startsWith(`${split?.shared}\n\n`)).toBe(true);
  expect(thread).toBe(split?.thread);
}

export function modelOverloaded(): ModelRule {
  return { error: { status: 529, message: "Overloaded" } };
}

export function modelRejected(): ModelRule {
  return { error: { status: 400, message: "Invalid request" } };
}

export function modelRateLimited(retryAfterSeconds: number): ModelRule {
  return {
    error: {
      status: 429,
      message: "Rate limited",
      headers: { "retry-after": String(retryAfterSeconds) },
    },
  };
}

export function replyCutOff(text: string): ModelRule {
  return { reply: [{ type: "text", text }], finish: "length" };
}

export function streamDisconnected(text: string): ModelRule {
  return {
    match: { stream: true },
    reply: [{ type: "text", text }],
    fault: { kind: "disconnect", afterChunks: 1 },
  };
}

export function replyRule(reply: AssistantMessage): ModelRule {
  if (reply.stopReason !== "stop" && reply.stopReason !== "toolUse") {
    throw new Error(`The emulator cannot end a reply with ${reply.stopReason}`);
  }
  return {
    reply: reply.content.map((part) => {
      if (part.type === "text") {
        return { type: "text", text: part.text };
      }
      if (part.type === "toolCall") {
        return {
          type: "tool_call",
          name: part.name,
          arguments: part.arguments,
          id: part.id,
        };
      }
      throw new Error(`The emulator cannot reply with ${part.type}`);
    }),
  };
}

export async function setModelReplies(
  replies: Array<AssistantMessage | ModelRule>,
): Promise<void> {
  await setModelRules(
    replies.map((reply) => ({
      ...("role" in reply ? replyRule(reply) : reply),
      times: 1,
    })),
  );
}
