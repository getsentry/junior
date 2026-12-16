import { describe, expect, it } from "vitest";
import {
  isPersonInput,
  LISTED_TURN_TOOLS,
  turnBehavior,
} from "@/threads/kind-behavior";
import { turnPrompt } from "@/threads/fork-prompt";
import type { ThreadKind } from "@/threads/store";

const KINDS = [
  "thread",
  "task",
  "automation",
  "lead",
  "quick_question",
] as const satisfies readonly ThreadKind[];

const rootTurn = {
  delivery: "location",
  promptMode: "conversation",
  idleNeedsPendingWork: false,
  waitsForSignIn: true,
  gated: false,
  sessionTasks: true,
  conversationMetadata: true,
  relatedConversations: true,
  slackFacts: true,
  tools: {
    agents: "children",
    inbox: true,
    joinLeave: true,
    userCustomization: true,
    settings: true,
    reply: false,
    reportBlocked: "none",
    noReply: true,
    postsToLocation: true,
  },
};

const personInThreadTurn = {
  ...rootTurn,
  promptMode: "thread",
  sender: "person",
  sessionTasks: false,
  relatedConversations: false,
  slackFacts: false,
  tools: {
    ...rootTurn.tools,
    agents: "children_and_parent",
    postsToLocation: false,
  },
};

const agentInThreadTurn = {
  delivery: "conversation",
  promptMode: "thread",
  sender: "agent",
  idleNeedsPendingWork: false,
  waitsForSignIn: false,
  gated: false,
  sessionTasks: false,
  conversationMetadata: true,
  relatedConversations: false,
  slackFacts: false,
  tools: {
    agents: "children_and_parent",
    inbox: false,
    joinLeave: false,
    userCustomization: false,
    settings: false,
    reply: false,
    reportBlocked: "parent",
    noReply: false,
    postsToLocation: false,
  },
};

const { sender: _sender, ...childAgentTurn } = agentInThreadTurn;
const agentInTaskTurn = {
  ...childAgentTurn,
  promptMode: "child_agent",
  conversationMetadata: false,
};

const automationTurn = {
  delivery: "conversation",
  promptMode: "automation",
  sender: "automation",
  idleNeedsPendingWork: true,
  waitsForSignIn: true,
  gated: true,
  sessionTasks: true,
  conversationMetadata: false,
  relatedConversations: false,
  slackFacts: true,
  tools: {
    ...rootTurn.tools,
    settings: false,
    reply: true,
    reportBlocked: "automation",
  },
};

describe("turnBehavior", () => {
  it.each([
    { kind: "thread", hasParent: false, personInput: true, expected: rootTurn },
    {
      kind: "thread",
      hasParent: false,
      personInput: false,
      expected: {
        ...rootTurn,
        relatedConversations: false,
        tools: { ...rootTurn.tools, settings: false },
      },
    },
    {
      kind: "quick_question",
      hasParent: false,
      personInput: true,
      expected: { ...rootTurn, relatedConversations: false },
    },
    {
      kind: "automation",
      hasParent: false,
      personInput: true,
      expected: {
        ...rootTurn,
        promptMode: "automation",
        sender: "person",
        relatedConversations: false,
      },
    },
    {
      kind: "automation",
      hasParent: false,
      personInput: false,
      expected: automationTurn,
    },
    {
      kind: "thread",
      hasParent: true,
      personInput: true,
      expected: personInThreadTurn,
    },
    {
      kind: "thread",
      hasParent: true,
      personInput: false,
      expected: agentInThreadTurn,
    },
    {
      kind: "task",
      hasParent: true,
      personInput: false,
      expected: agentInTaskTurn,
    },
  ] as const)(
    "gives a $kind Turn with a parent $hasParent and person input $personInput its behavior",
    ({ kind, hasParent, personInput, expected }) => {
      expect(turnBehavior({ kind, hasParent, personInput })).toEqual(expected);
    },
  );

  it("lists every tool that a Turn of any kind can use", () => {
    const enabled = (tools: Record<string, unknown>) =>
      Object.keys(tools).filter(
        (name) => tools[name] !== false && tools[name] !== "none",
      );
    const listed = enabled(LISTED_TURN_TOOLS);
    for (const kind of KINDS) {
      for (const hasParent of [false, true]) {
        for (const personInput of [false, true]) {
          if (kind === "task" && personInput) continue;
          const { tools } = turnBehavior({ kind, hasParent, personInput });
          expect(listed).toEqual(expect.arrayContaining(enabled(tools)));
        }
      }
    }
  });

  it("rejects a person's input on a task", () => {
    expect(() =>
      turnBehavior({ kind: "task", hasParent: true, personInput: true }),
    ).toThrow("A task Thread cannot have a person's input");
  });

  it("gives every Turn of a Lead the same tools, and settings only to a person's", () => {
    const personTurn = turnBehavior({
      kind: "lead",
      hasParent: false,
      personInput: true,
    });
    expect(
      turnBehavior({ kind: "lead", hasParent: false, personInput: false }),
    ).toEqual({
      ...personTurn,
      tools: { ...personTurn.tools, settings: false },
    });
    expect(personTurn.promptMode).toBe("lead");
  });

  it("counts only Slack and web input as a person's", () => {
    expect(
      ["slack", "web", "event", "local", undefined].map(isPersonInput),
    ).toEqual([true, true, false, false, false]);
  });
});

describe("turnPrompt", () => {
  const childTurn = turnBehavior({
    kind: "task",
    hasParent: true,
    personInput: false,
  });
  const quickQuestion = turnBehavior({
    kind: "quick_question",
    hasParent: false,
    personInput: true,
  });
  const changes = (sections: Record<string, string | null>) => {
    const base = Object.entries(sections);
    return {
      set: base.flatMap(([tag, text]) => (text === null ? [] : [tag])),
      removed: base.flatMap(([tag, text]) => (text === null ? [tag] : [])),
    };
  };

  it("keeps a Thread that is not a fork on its own prompt", () => {
    expect(turnPrompt(childTurn, undefined)).toEqual({
      promptMode: "child_agent",
      sender: undefined,
      sections: {},
      baseSections: {},
    });
  });

  it("updates a root's system prompt to a fork child's rules", () => {
    const prompt = turnPrompt(childTurn, {
      promptMode: "conversation",
      platform: "slack",
    });
    expect(prompt).toMatchObject({
      promptMode: "conversation",
      platform: "slack",
      sender: undefined,
    });
    const { set, removed } = changes(prompt.sections);
    expect(set).toContain("child-agent-run");
    expect(removed).toEqual(
      expect.arrayContaining(["task-execution", "slack-actions"]),
    );
  });

  it("uses the sender of a source mode that has the fork's rules", () => {
    const prompt = turnPrompt(childTurn, {
      promptMode: "thread",
      platform: "local",
    });
    expect(prompt.sender).toBe("agent");
    expect(prompt.sections).toEqual(prompt.baseSections);
  });

  it("updates a Slack source's system prompt for a Quick question on the web", () => {
    const prompt = turnPrompt(quickQuestion, {
      promptMode: "conversation",
      platform: "slack",
    });
    expect(changes(prompt.sections).removed).toEqual(["slack-actions"]);
    expect(prompt.sections["output"]).not.toBe(prompt.baseSections["output"]);
  });
});
