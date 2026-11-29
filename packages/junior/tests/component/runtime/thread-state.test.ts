import { getAppContext } from "@/app/context";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  getPersistedSandboxState,
  getPersistedThreadState,
  persistThreadStateById,
} from "@/chat/runtime/thread-state";
import { disconnectStateAdapter, getStateAdapter } from "@/chat/state/adapter";
import { JUNIOR_THREAD_STATE_TTL_MS } from "@/chat/state/ttl";
import { useAppContext } from "../../fixtures/app-context";

useAppContext();

const originalStateAdapter = process.env["JUNIOR_STATE_ADAPTER"];

describe("thread sandbox state", () => {
  beforeEach(async () => {
    process.env["JUNIOR_STATE_ADAPTER"] = "memory";
    await disconnectStateAdapter();
  });

  afterEach(async () => {
    await disconnectStateAdapter();
    if (originalStateAdapter === undefined) {
      delete process.env["JUNIOR_STATE_ADAPTER"];
    } else {
      process.env["JUNIOR_STATE_ADAPTER"] = originalStateAdapter;
    }
  });

  it("keeps the last tool session and clears stale fields when the replacement reference omits them", async () => {
    const conversationId = "local:test:thread-sandbox-state";
    const toolSession = { sandboxId: "sandbox-old", sessionId: "session-old" };
    await persistThreadStateById(getAppContext(), conversationId, {
      sandboxRef: {
        id: "sandbox-old",
        profileHash: "profile-old",
        toolSession,
      },
    });
    expect(
      getPersistedSandboxState(
        await getPersistedThreadState(getAppContext(), conversationId),
      ),
    ).toEqual({ id: "sandbox-old", profileHash: "profile-old", toolSession });

    await persistThreadStateById(getAppContext(), conversationId, {
      sandboxRef: { id: "sandbox-new" },
    });

    const state = await getPersistedThreadState(
      getAppContext(),
      conversationId,
    );
    expect(state).toMatchObject({
      app_sandbox_id: "sandbox-new",
      app_sandbox_dependency_profile_hash: "",
      app_sandbox_tool_session_id: "",
    });
    expect(getPersistedSandboxState(state)).toEqual({ id: "sandbox-new" });
  });

  it("clears both fields when the sandbox reference is removed", async () => {
    const conversationId = "local:test:thread-sandbox-clear";
    await persistThreadStateById(getAppContext(), conversationId, {
      sandboxRef: { id: "sandbox-old", profileHash: "profile-old" },
    });

    await persistThreadStateById(getAppContext(), conversationId, {
      sandboxRef: null,
    });

    const state = await getPersistedThreadState(
      getAppContext(),
      conversationId,
    );
    expect(state).toMatchObject({
      app_sandbox_id: "",
      app_sandbox_dependency_profile_hash: "",
    });
    expect(getPersistedSandboxState(state)).toBeUndefined();
  });

  it("writes thread scratch with Junior's 7-day TTL", async () => {
    const stateAdapter = getStateAdapter();
    const set = vi.spyOn(stateAdapter, "set");
    const conversationId = "local:test:thread-scratch-ttl";
    await persistThreadStateById(getAppContext(), conversationId, {
      sandboxRef: { id: "sandbox-ttl" },
    });
    expect(set).toHaveBeenCalledWith(
      `thread-state:${conversationId}`,
      expect.objectContaining({ app_sandbox_id: "sandbox-ttl" }),
      JUNIOR_THREAD_STATE_TTL_MS,
    );
  });
});
