import { createMemoryState } from "@chat-adapter/state-memory";
import { beforeEach, afterEach, describe, expect, it } from "vitest";
import { isSlackWorkspaceMember } from "@/chat/ingress/workspace-membership";
import { runWithWorkspaceTeamId } from "@/chat/slack/workspace-context";
import { getAppContext } from "@/app/context";
import { useAppContext } from "../../fixtures/app-context";

const LOCAL_TEAM = "T0LOCAL";

useAppContext();

describe("isSlackWorkspaceMember", () => {
  let state: ReturnType<typeof createMemoryState>;
  beforeEach(async () => {
    state = createMemoryState();
    await state.connect();
  });
  afterEach(async () => {
    await state.disconnect();
  });
  it("rejects an author when the workspace context is missing", async () => {
    await expect(
      isSlackWorkspaceMember(getAppContext(), { user_team: LOCAL_TEAM }, state),
    ).resolves.toBe(false);
  });

  it.each([
    undefined,
    null,
    "not an event",
    [],
    {},
    { team: LOCAL_TEAM, team_id: LOCAL_TEAM },
    { user_team: LOCAL_TEAM },
    { user: "U123", user_team: "", source_team: LOCAL_TEAM },
    { user: "U123", user_team: 123, source_team: LOCAL_TEAM },
    { user: "U123", user_team: null, source_team: LOCAL_TEAM },
    { user: "U123", source_team: 123 },
  ])("rejects missing or malformed author fields: %j", async (raw) => {
    await runWithWorkspaceTeamId(LOCAL_TEAM, async () => {
      await expect(
        isSlackWorkspaceMember(getAppContext(), raw, state),
      ).resolves.toBe(false);
    });
  });
});
