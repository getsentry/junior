import { describe, expect, it, vi } from "vitest";
import {
  decideSubscribedSlackThreadReply,
  getSubscribedReplyPreflightDecision,
  SubscribedReplyReason,
  type SubscribedDecisionInput,
} from "@/chat/services/subscribed-decision";
import { patchConfig } from "../../fixtures/config";
import { useAppContext } from "../../fixtures/app-context";
import {
  routeCaseInput,
  ROUTE_CASES,
} from "../../fixtures/passive-routing/cases";
import { DEV_ROUTE_CASES } from "../../fixtures/passive-routing/dev-cases";
import { PATTERN_ROUTE_CASES } from "../../fixtures/passive-routing/pattern-cases";

const testApp = useAppContext();

function makeInput(
  overrides: Partial<SubscribedDecisionInput> = {},
): SubscribedDecisionInput {
  return {
    rawText: "hello",
    text: "hello",
    hasAttachments: false,
    isExplicitMention: false,
    context: { conversationId: "slack:C123:1700000000.000" },
    ...overrides,
  };
}

function routedInput(id: string): SubscribedDecisionInput {
  const routeCase = [
    ...ROUTE_CASES,
    ...DEV_ROUTE_CASES,
    ...PATTERN_ROUTE_CASES,
  ].find((entry) => entry.id === id);
  if (!routeCase) throw new Error(`No route case ${id}`);
  const { latest, messages } = routeCaseInput(routeCase);
  return makeInput({
    rawText: latest.text,
    text: latest.text,
    route: { latest, messages },
  });
}

type CompleteDecision = Parameters<
  typeof decideSubscribedSlackThreadReply
>[1]["completeDecision"];

function routeAnswer(choice: string, probability: number | undefined) {
  const probabilities =
    probability === undefined ? undefined : { [choice]: probability };
  return { answers: { route: { choice, probabilities } } };
}

describe("subscribed reply decision", () => {
  it("skips non-mention replies when passive-routing is off", async () => {
    const configured = patchConfig(testApp(), { experimental: {} });
    const completeDecision = vi.fn();

    await expect(
      decideSubscribedSlackThreadReply(configured, {
        botUserName: "junior",
        modelId: "router-model",
        input: makeInput({
          rawText: "what did you just say?",
          text: "what did you just say?",
          isExplicitMention: false,
        }),
        completeDecision,
        logClassifierFailure: vi.fn(),
      }),
    ).resolves.toEqual({
      shouldReply: false,
      reason: SubscribedReplyReason.PassiveDisabled,
      reasonDetail: "passive-routing",
    });
    expect(completeDecision).not.toHaveBeenCalled();
  });

  it("still replies to explicit mentions when passive routing is off", async () => {
    const configured = patchConfig(testApp(), { experimental: {} });
    const completeDecision = vi.fn();

    await expect(
      decideSubscribedSlackThreadReply(configured, {
        botUserName: "junior",
        modelId: "router-model",
        input: makeInput({
          rawText: "please continue",
          text: "please continue",
          isExplicitMention: true,
        }),
        completeDecision,
        logClassifierFailure: vi.fn(),
      }),
    ).resolves.toEqual({
      shouldReply: true,
      reason: SubscribedReplyReason.ExplicitMention,
    });
    expect(completeDecision).not.toHaveBeenCalled();
  });

  it.each([
    "!stop",
    "!STOP",
    "!stop don't continue with this task",
    "please leave this alone !stop",
    "ok enough for now !stop thanks",
    "<@U0APP> keep going unless I say !stop later",
  ])("unsubscribes for %s without the classifier", async (text) => {
    const completeDecision = vi.fn();

    await expect(
      decideSubscribedSlackThreadReply(testApp(), {
        botUserName: "junior",
        modelId: "router-model",
        input: makeInput({
          rawText: text,
          text,
          isExplicitMention: text.startsWith("<@U0APP>"),
        }),
        completeDecision,
        logClassifierFailure: vi.fn(),
      }),
    ).resolves.toEqual({
      shouldReply: false,
      shouldUnsubscribe: true,
      reason: SubscribedReplyReason.ThreadOptOut,
      reasonDetail: "!stop",
    });
    expect(completeDecision).not.toHaveBeenCalled();
  });

  it.each([
    {
      name: "stop after mention strip",
      rawText: "<@U0APP> stop",
      text: "stop",
    },
    {
      name: "stop with trailing punctuation",
      rawText: "@jr stop.",
      text: "stop.",
    },
    {
      name: "stop without a mention",
      rawText: "stop",
      text: "stop",
      isExplicitMention: false,
    },
  ])("unsubscribes when the whole message is $name", async (fixture) => {
    const completeDecision = vi.fn();

    await expect(
      decideSubscribedSlackThreadReply(testApp(), {
        botUserName: "junior",
        modelId: "router-model",
        input: makeInput({
          rawText: fixture.rawText,
          text: fixture.text,
          isExplicitMention: fixture.isExplicitMention ?? true,
        }),
        completeDecision,
        logClassifierFailure: vi.fn(),
      }),
    ).resolves.toEqual({
      shouldReply: false,
      shouldUnsubscribe: true,
      reason: SubscribedReplyReason.ThreadOptOut,
      reasonDetail: "stop",
    });
    expect(completeDecision).not.toHaveBeenCalled();
  });

  it.each([
    "stop the worker and restart it",
    "please stop",
    "stop — I meant staging, not prod",
    "stop spamming",
    "please continue with the PR checks",
  ])("does not treat %s as stop", async (text) => {
    const completeDecision = vi.fn();

    await expect(
      decideSubscribedSlackThreadReply(testApp(), {
        botUserName: "junior",
        modelId: "router-model",
        input: makeInput({
          rawText: text,
          text,
          isExplicitMention: true,
        }),
        completeDecision,
        logClassifierFailure: vi.fn(),
      }),
    ).resolves.toEqual({
      shouldReply: true,
      reason: SubscribedReplyReason.ExplicitMention,
    });
    expect(completeDecision).not.toHaveBeenCalled();
  });

  it.each([
    {
      name: "a leading named mention",
      rawText: "@Cursor can you take this one?",
      text: "@Cursor can you take this one?",
      expected: "named_mention:Cursor",
    },
    {
      name: "a leading Slack mention",
      rawText: "<@UCURSOR> can you take this one?",
      text: "<@UCURSOR> can you take this one?",
      expected: "slack_mention",
    },
  ])("preflight-skips $name addressed to another party", (fixture) => {
    expect(
      getSubscribedReplyPreflightDecision({
        botUserName: "junior",
        rawText: fixture.rawText,
        text: fixture.text,
        isExplicitMention: false,
      }),
    ).toEqual({
      shouldReply: false,
      reason: SubscribedReplyReason.DirectedToOtherParty,
      reasonDetail: fixture.expected,
    });
  });

  it.each([
    {
      text: "<@U0BOB> can you take a look at the timeout change when you get a sec? you reviewed it",
      expected: {
        reason: "directed_to_other_party",
        reasonDetail: "slack_mention",
      },
    },
    {
      text: "<@U0BOB> did the rollback finish? want to unblock the deploy queue",
      expected: {
        reason: "directed_to_other_party",
        reasonDetail: "slack_mention",
      },
    },
    {
      text: "<@U0BOB> ¿ya terminaste con el rollback? te espero para mergear",
      expected: {
        reason: "directed_to_other_party",
        reasonDetail: "slack_mention",
      },
    },
    {
      text: "ok",
      expected: { reason: "side_conversation", reasonDetail: "acknowledgment" },
    },
    {
      text: "thanks!!",
      expected: { reason: "side_conversation", reasonDetail: "acknowledgment" },
    },
  ])("stays quiet on $text without the model", async ({ text, expected }) => {
    const completeDecision = vi.fn();

    await expect(
      decideSubscribedSlackThreadReply(testApp(), {
        botUserName: "junior",
        modelId: "router-model",
        input: makeInput({ rawText: text, text }),
        completeDecision,
        logClassifierFailure: vi.fn(),
      }),
    ).resolves.toEqual({ shouldReply: false, ...expected });
    expect(completeDecision).not.toHaveBeenCalled();
  });

  it.each([
    "@Cursor and @junior can one of you take this?",
    "please ask @Cursor to look at this later",
  ])("does not preflight-skip %s", (text) => {
    expect(
      getSubscribedReplyPreflightDecision({
        botUserName: "junior",
        rawText: text,
        text,
        isExplicitMention: false,
      }),
    ).toBeUndefined();
  });

  it.each([
    {
      name: "a confident reply",
      choice: "reply",
      probability: 0.95,
      expected: { shouldReply: true, reasonDetail: "model" },
    },
    {
      name: "an unsure reply",
      choice: "reply",
      probability: 0.65,
      expected: { shouldReply: false, reasonDetail: "model" },
    },
    {
      name: "a reply without probabilities",
      choice: "reply",
      probability: undefined,
      expected: { shouldReply: false, reasonDetail: "model" },
    },
    {
      name: "a stay-quiet decision",
      choice: "stay_quiet",
      probability: 0.95,
      expected: { shouldReply: false, reasonDetail: "model" },
    },
  ])("maps $name onto the runtime decision", async (fixture) => {
    await expect(
      decideSubscribedSlackThreadReply(testApp(), {
        botUserName: "junior",
        modelId: "router-model",
        input: routedInput("R03"),
        completeDecision: vi.fn<CompleteDecision>(async () => ({
          ...routeAnswer(fixture.choice, fixture.probability),
          costUsd: 0.00023,
        })),
        logClassifierFailure: vi.fn(),
      }),
    ).resolves.toEqual({
      costUsd: 0.00023,
      reason: SubscribedReplyReason.PassiveRoute,
      ...fixture.expected,
    });
  });

  it("asks the model with the plain thread and the reply and stay-quiet routes", async () => {
    const completeDecision = vi.fn<CompleteDecision>(async () =>
      routeAnswer("stay_quiet", 0.9),
    );

    await decideSubscribedSlackThreadReply(testApp(), {
      botUserName: "junior",
      modelId: "router-model",
      input: routedInput("R03"),
      completeDecision,
      logClassifierFailure: vi.fn(),
    });

    const call = completeDecision.mock.calls[0]?.[0];
    expect(call).toMatchObject({
      modelId: "router-model",
      operation: "passive_reply_route",
    });
    expect(call?.state).toContain(": @Sam owns it, per the CODEOWNERS file.");
    expect(Object.keys(call?.questions.route.criteria ?? {})).toEqual([
      "reply",
      "stay_quiet",
    ]);
  });

  it("lets a router rule decide without the model", async () => {
    const completeDecision = vi.fn();

    await expect(
      decideSubscribedSlackThreadReply(testApp(), {
        botUserName: "junior",
        modelId: "router-model",
        input: routedInput("B11"),
        completeDecision,
        logClassifierFailure: vi.fn(),
      }),
    ).resolves.toEqual({
      shouldReply: false,
      reason: SubscribedReplyReason.PassiveRoute,
      reasonDetail: "floor_taken",
    });
    expect(completeDecision).not.toHaveBeenCalled();
  });

  it("fails closed when the decision model returns an unknown route", async () => {
    const logClassifierFailure = vi.fn();
    const input = routedInput("R03");

    await expect(
      decideSubscribedSlackThreadReply(testApp(), {
        botUserName: "junior",
        modelId: "router-model",
        input,
        completeDecision: vi.fn<CompleteDecision>(async () =>
          routeAnswer("maybe", 1),
        ),
        logClassifierFailure,
      }),
    ).resolves.toEqual({
      shouldReply: false,
      reason: SubscribedReplyReason.ClassifierError,
    });
    expect(logClassifierFailure).toHaveBeenCalledWith(expect.any(Error), input);
  });
});
