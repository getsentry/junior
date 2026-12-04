import { describe, expect, it } from "vitest";
import { createLocalSource } from "@sentry/junior-plugin-api";
import type { AgentRunOutcome } from "@/chat/runtime/agent-run-outcome";
import { executeAgentRun } from "@/chat/agent";
import { missingAutomationSkillReason } from "@/chat/automations/skill";
import { finalizeFailedTurnReplyWithEvent } from "@/chat/services/turn-failure-response";
import { useAppContext } from "../../fixtures/app-context";
import { useLogRecords } from "../../fixtures/logging";
import { useSentryCapture } from "../../fixtures/sentry";
import { useDatabase } from "../../fixtures/sql";

useDatabase();

const testApp = useAppContext({ env: { AI_MODEL: "openai/gpt-5.4" } });

// An Automation run whose skill is no longer installed fails at startup,
// before the model runs.
const RETIRED_SKILL_DISPATCH = { id: "automation-run-1", skill: "retired" };
const RETIRED_SKILL_ERROR = missingAutomationSkillReason("retired");

const LOCAL_DESTINATION = {
  platform: "local" as const,
  conversationId: "local:test:respond-error-path",
};
const LOCAL_SOURCE = createLocalSource(LOCAL_DESTINATION.conversationId);
describe("executeAgentRun error path", () => {
  const { events: sentEvents } = useSentryCapture();
  const records = useLogRecords();

  it("preserves sandbox dependency hash on non-retryable failures", async () => {
    const outcome = await executeAgentRun(testApp(), {
      conversationId: LOCAL_DESTINATION.conversationId,
      turnId: "turn-sandbox-failure",
      dispatch: RETIRED_SKILL_DISPATCH,
      instruction: { text: "hello" },
      destination: LOCAL_DESTINATION,
      source: LOCAL_SOURCE,
      state: {
        sandboxRef: {
          id: "sb-123",
          profileHash: "hash-abc",
        },
      },
    });
    const reply = outcome.status === "completed" ? outcome.result : undefined;
    expect(reply).toBeDefined();
    expect(reply!.diagnostics.outcome).toBe("provider_error");

    // Raw exception text stays in diagnostics; it is never reply text.
    expect(reply!.text).toBe("");
    expect(reply!.diagnostics.errorMessage).toBe(RETIRED_SKILL_ERROR);
    expect(reply!.diagnostics.assistantMessageCount).toBe(0);
    expect(reply!.sandboxRef).toEqual({
      id: "sb-123",
      profileHash: "hash-abc",
    });
    expect(reply!.diagnostics.outcome).toBe("provider_error");
    expect(reply!.diagnostics.modelId).toBe("openai/gpt-5.4");
    expect(reply!.diagnostics.reasoningLevel).toBe("high");
  });

  it("reports a startup failure once, with request context", async () => {
    const outcome: AgentRunOutcome = await executeAgentRun(testApp(), {
      conversationId: LOCAL_DESTINATION.conversationId,
      turnId: "turn-context-failure",
      dispatch: RETIRED_SKILL_DISPATCH,
      runId: "run-context-failure",
      instruction: { text: "hello" },
      actor: {
        platform: "local",
        userId: "local-user",
        userName: "alice",
      },
      destination: LOCAL_DESTINATION,
      source: LOCAL_SOURCE,
    });

    const failure = records.find(
      (record) => record.eventName === "agent.turn.provider_error",
    );
    expect(failure?.attributes).toMatchObject({
      "app.platform": "local",
      "app.run.id": "run-context-failure",
      "user.id": "local-user",
      "user.name": "alice",
      "gen_ai.conversation.id": LOCAL_DESTINATION.conversationId,
      "messaging.destination.name": LOCAL_DESTINATION.conversationId,
      "messaging.message.conversation_id": LOCAL_DESTINATION.conversationId,
      "messaging.system": "local",
    });

    // The run reports its own failure. The failure reply shows that event,
    // and nothing reports the failure again.
    const result = outcome.status === "completed" ? outcome.result : undefined;
    const finalized = finalizeFailedTurnReplyWithEvent(testApp(), {
      reply: result!,
    });
    const eventId = result!.diagnostics.eventId;
    expect(eventId).toBeDefined();
    expect(sentEvents.map((event) => event.event_id)).toEqual([eventId]);
    expect(sentEvents[0]?.extra).toMatchObject({
      "app.ai.failure_reason": "unknown",
      "app.ai.outcome": "provider_error",
    });
    expect(finalized.reply.text).toContain(`event_id=${eventId}`);
  });

  it("preserves configured reasoning in failure diagnostics", async () => {
    const outcome = await executeAgentRun(testApp(), {
      conversationId: LOCAL_DESTINATION.conversationId,
      turnId: "turn-reasoning-failure",
      dispatch: RETIRED_SKILL_DISPATCH,
      instruction: { text: "hello" },
      reasoning: "low",
      destination: LOCAL_DESTINATION,
      source: LOCAL_SOURCE,
    });
    const reply = outcome.status === "completed" ? outcome.result : undefined;

    expect(reply).toBeDefined();
    expect(reply!.diagnostics.outcome).toBe("provider_error");
    expect(reply!.diagnostics.reasoningLevel).toBe("low");
  });

  it("propagates pre-commit failures when durable input commit is required", async () => {
    await expect(
      executeAgentRun(testApp(), {
        conversationId: LOCAL_DESTINATION.conversationId,
        turnId: "turn-input-failure",
        dispatch: RETIRED_SKILL_DISPATCH,
        instruction: { text: "hello" },
        destination: LOCAL_DESTINATION,
        source: LOCAL_SOURCE,
        durability: {
          onInputCommitted: async () => {
            throw new Error("input should not commit before startup succeeds");
          },
        },
      }),
    ).rejects.toThrow(RETIRED_SKILL_ERROR);
  });

  it("hard-fails missing destinations", async () => {
    await expect(
      executeAgentRun(testApp(), {
        conversationId: LOCAL_DESTINATION.conversationId,
        turnId: "turn-missing-destination",
        instruction: { text: "hello" },
      } as Parameters<typeof executeAgentRun>[1]),
    ).rejects.toThrow("Assistant reply generation requires a destination");
  });

  it("hard-fails Actor platform and Source kind mismatches", async () => {
    await expect(
      executeAgentRun(testApp(), {
        conversationId: LOCAL_DESTINATION.conversationId,
        turnId: "turn-actor-mismatch",
        instruction: { text: "hello" },
        destination: LOCAL_DESTINATION,
        source: LOCAL_SOURCE,
        actor: {
          platform: "slack",
          teamId: "T123",
          userId: "U123",
        },
      }),
    ).rejects.toThrow(
      'Actor platform "slack" does not match Source kind "local"',
    );
  });

  it("hard-fails conflicting local conversation identities", async () => {
    await expect(
      executeAgentRun(testApp(), {
        conversationId: "local:test:different-conversation",
        turnId: "turn-conversation-mismatch",
        instruction: { text: "hello" },
        destination: LOCAL_DESTINATION,
        source: LOCAL_SOURCE,
      }),
    ).rejects.toThrow(
      "Source, destination, and run conversation IDs do not match",
    );
  });
});
