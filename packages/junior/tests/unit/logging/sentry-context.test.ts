import { describe, expect, it, vi } from "vitest";
import {
  logException,
  setSentryScopeContext,
  withLogContext,
} from "@/chat/logging";
import * as Sentry from "@/chat/sentry";
import { useSentryCapture } from "../../fixtures/sentry";

const sentry = useSentryCapture();

describe("Sentry context", () => {
  it("keeps user attributes in scoped context without tagging them", () => {
    const scope = new Sentry.Scope();

    setSentryScopeContext(scope, {
      "gen_ai.conversation.id": "thread_123",
      "user.id": "U123",
      "user.name": "alice",
      "user.email": "alice@example.com",
      "gen_ai.request.model": "openai/gpt-5.4",
    });

    const data = scope.getScopeData();
    expect(data.user).toEqual({
      id: "U123",
      ip_address: null,
      username: "alice",
      email: "alice@example.com",
    });
    expect(data.tags["gen_ai.request.model"]).toBe("openai/gpt-5.4");
    for (const key of ["gen_ai.conversation.id", "user.id", "user.name"]) {
      expect(data.tags).not.toHaveProperty([key]);
    }
    expect(data.contexts["app"]).toEqual(
      expect.objectContaining({
        "user.id": "U123",
        "user.name": "alice",
        "user.email": "alice@example.com",
      }),
    );
  });

  it("applies bound and local context when capturing exceptions", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    const eventId = await withLogContext(
      {
        threadId: "thread_123",
        platform: "slack",
        userId: "U123",
        userName: "alice",
        userEmail: "Alice@Example.COM",
        assistantUserName: "junior",
        modelId: "openai/gpt-5.4",
      },
      async () => logException(new Error("boom"), "turn.failed"),
    );

    expect(sentry.events).toHaveLength(1);
    const event = sentry.events[0];
    expect(eventId).toBe(event?.event_id);
    expect(event?.user).toEqual({
      id: "U123",
      ip_address: null,
      username: "alice",
      email: "alice@example.com",
    });
    expect(event?.tags).toEqual(
      expect.objectContaining({
        "gen_ai.agent.name": "junior",
        "gen_ai.request.model": "openai/gpt-5.4",
      }),
    );
    expect(event?.contexts?.["app"]).toEqual(
      expect.objectContaining({
        "gen_ai.conversation.id": "thread_123",
        "gen_ai.request.model": "openai/gpt-5.4",
        "messaging.system": "slack",
      }),
    );
    expect(event?.exception?.values?.[0]?.value).toBe("boom");
  });

  it("lets explicit exception attributes override inherited tags", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    await withLogContext({ modelId: "xai/grok-4.5" }, async () => {
      logException(new Error("boom"), "turn.failed", {
        "gen_ai.request.model": "openai/gpt-6-luna",
      });
    });

    expect(sentry.events[0]?.tags?.["gen_ai.request.model"]).toBe(
      "openai/gpt-6-luna",
    );
  });
});
