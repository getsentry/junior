import { Agent } from "@earendil-works/pi-agent-core";
import {
  createAssistantMessageEventStream,
  toToolDeclaration,
  type AssistantMessage,
  type Context,
  type Model,
  type SystemMessage,
} from "@earendil-works/pi-ai";
import { Type } from "@sinclair/typebox";
import { describe, expect, it } from "vitest";
import {
  agentRequestContext,
  foldSystemMessages,
  readAgentHistory,
  requestPrefixUpdate,
  withAgentRequest,
  writeAgentHistory,
  type AgentRequestStreamFn,
} from "@/chat/pi/agent-history";
import type { PiMessage } from "@/chat/pi/messages";
import type { RequestPrefix } from "@/core/prompt/system-messages";

const model = {
  id: "anthropic/claude-test",
  api: "anthropic-messages",
  provider: "vercel-ai-gateway",
  compat: { supportsMidConvoSystemMessages: true },
} as Model<"anthropic-messages">;

const lookup = {
  name: "lookup",
  description: "Look up a record.",
  parameters: Type.Object({ id: Type.String() }),
};

const PREFIX: RequestPrefix = {
  sections: { identity: "You are a helper.", rules: "Be brief." },
  tools: [lookup],
};

function system(
  content: string,
  fields: Partial<SystemMessage> = {},
): SystemMessage {
  return { role: "system", content, timestamp: 0, ...fields };
}

function user(text: string): PiMessage {
  return { role: "user", content: text, timestamp: 0 };
}

function assistant(text: string): AssistantMessage {
  return {
    role: "assistant",
    content: [{ type: "text", text }],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "stop",
    timestamp: 0,
  };
}

describe("agent history", () => {
  it("reads history without the leading system message", () => {
    const messages = [system("prompt"), user("a"), system("rules"), user("b")];

    expect(readAgentHistory(messages)).toEqual([
      user("a"),
      system("rules"),
      user("b"),
    ]);
  });

  it("writes history after the leading system message of the agent", () => {
    const current = [system("prompt"), user("old")];

    expect(
      writeAgentHistory(current, [system("saved"), user("a"), user("b")]),
    ).toEqual([system("prompt"), system("saved"), user("a"), user("b")]);
  });

  it("writes a copy of history when the agent has no system message", () => {
    const history = [user("a")];
    const written = writeAgentHistory([user("old")], history);

    expect(written).toEqual(history);
    expect(written).not.toBe(history);
  });

  it("folds system messages into their current content and sections", () => {
    const tool = {
      name: "lookup",
      description: "Look up a record.",
      parameters: Type.Object({}),
    };

    expect(
      foldSystemMessages([
        user("a"),
        system("Use the rules.", {
          sections: { skills: "<skills>a</skills>", tools: "<tools></tools>" },
          timestamp: 1,
        }),
        user("b"),
        system("", {
          sections: { skills: "<skills>b</skills>", tools: null },
          toolsAdded: [tool],
          timestamp: 2,
        }),
      ]),
    ).toEqual(
      system("Use the rules.", {
        sections: { skills: "<skills>b</skills>" },
        timestamp: 1,
      }),
    );
    expect(foldSystemMessages([user("a")])).toBeUndefined();
    expect(
      foldSystemMessages([system("", { toolsAdded: [tool] })]),
    ).toBeUndefined();
  });

  it("sends Junior's prompt, tools, and history to the stream path", async () => {
    const tools = [
      {
        name: "lookup",
        label: "Lookup",
        description: "Look up a record.",
        parameters: Type.Object({ id: Type.String() }),
        execute: async () => ({ content: [], details: undefined }),
      },
    ];
    const contexts: Context[] = [];
    const base: AgentRequestStreamFn = (_model, context) => {
      contexts.push(context);
      const message = assistant("Done.");
      const stream = createAssistantMessageEventStream();
      queueMicrotask(() => {
        stream.push({ type: "start", partial: message });
        stream.push({ type: "done", reason: "stop", message });
      });
      return stream;
    };
    const agent = new Agent({
      getApiKey: () => "gateway-key",
      streamFn: withAgentRequest(base, () => PREFIX),
      initialState: { model, systemPrompt: "Not sent.", tools },
    });

    const saved = system("Use the rules.", {
      sections: { skills: "<skills>a</skills>" },
    });
    agent.state.messages = writeAgentHistory(agent.state.messages, [
      user("Check CI."),
      assistant("Checked."),
      saved,
    ]);

    await agent.prompt("Fix the failing check.");

    expect(contexts).toEqual([
      {
        systemPrompt: "You are a helper.\n\nBe brief.",
        messages: [
          user("Check CI."),
          assistant("Checked."),
          saved,
          {
            role: "user",
            content: [{ type: "text", text: "Fix the failing check." }],
            timestamp: expect.any(Number),
          },
        ],
        tools: [lookup],
      },
    ]);
  });

  it("sends only the sections and tools that differ from the kept prefix", () => {
    const search = { ...lookup, name: "search" };
    const history = [
      user("a"),
      system("", { sections: { skills: "<skills>a</skills>" } }),
    ];

    expect(
      requestPrefixUpdate(
        PREFIX,
        history,
        {
          sections: {
            identity: "You are a helper.",
            skills: "<skills>a</skills>",
            tools: null,
          },
          tools: [{ ...lookup, description: "Find a record." }, search],
        },
        5,
      ),
    ).toEqual(
      system("", {
        sections: { rules: null },
        toolsAdded: [
          toToolDeclaration({ ...lookup, description: "Find a record." }),
          toToolDeclaration(search),
        ],
        toolsRemoved: [{ name: "lookup" }],
        timestamp: 5,
      }),
    );
    expect(
      requestPrefixUpdate(
        PREFIX,
        history,
        {
          sections: { ...PREFIX.sections, skills: "<skills>a</skills>" },
          tools: [lookup],
        },
        5,
      ),
    ).toBeUndefined();
  });

  it("folds leading system messages into the kept prefix by section name", () => {
    const leading = system("", {
      sections: { rules: "Be kind.", skills: "<skills>a</skills>" },
      toolsRemoved: [lookup],
    });
    const later = system("", { sections: { rules: "Be direct." } });
    const history = [leading, user("a"), assistant("b"), later, user("c")];

    expect(agentRequestContext(model, PREFIX, history)).toEqual({
      systemPrompt: "You are a helper.\n\nBe kind.\n\n<skills>a</skills>",
      messages: [user("a"), assistant("b"), later, user("c")],
      tools: [],
    });
    // A model without later system messages gets all of them folded.
    expect(agentRequestContext({ compat: undefined }, PREFIX, history)).toEqual(
      {
        systemPrompt: "You are a helper.\n\nBe direct.\n\n<skills>a</skills>",
        messages: [user("a"), assistant("b"), user("c")],
        tools: [],
      },
    );
  });
});
