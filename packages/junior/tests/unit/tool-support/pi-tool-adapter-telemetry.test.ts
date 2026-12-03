import { describe, expect, it } from "vitest";
import type { AnyToolDefinition } from "@/chat/tool-support/definition";
import { createPiAgentTools } from "@/chat/tool-support/pi-tool-adapter";
import { useAppContext } from "../../fixtures/app-context";
import { useSentryCapture } from "../../fixtures/sentry";

const testApp = useAppContext();
const sentry = useSentryCapture();

describe("createPiAgentTools telemetry", () => {
  it("reports metadata for private tool results without exposing content", async () => {
    const tools: Record<string, AnyToolDefinition> = {
      inspect: {
        description: "Inspect a private value.",
        inputSchema: { type: "object", properties: {} },
        execute: async () => ({
          secret: "private result",
        }),
      },
    };
    const [tool] = createPiAgentTools(testApp(), tools, {} as never, {
      spanContext: {},
      searchToolsRerank: {
        cost: { owner: "none" },
        modelId: "test-fast-model",
      },
      conversationPrivacy: "private",
    });

    await tool!.execute!("call-1", {});

    const attributes = sentry.spans.find(
      (span) => span.attributes?.["gen_ai.tool.call.id"] === "call-1",
    )?.attributes;
    expect(attributes?.["gen_ai.tool.call.result"]).toContain(
      '"type":"object"',
    );
    expect(attributes?.["gen_ai.tool.call.result"]).not.toContain(
      "private result",
    );
    expect(attributes?.["gen_ai.tool.call.result.keys"]).toContain("secret");
    expect(attributes?.["gen_ai.tool.call.result.size"]).toBe(
      JSON.stringify({
        secret: "private result",
      }).length,
    );
  });
});
