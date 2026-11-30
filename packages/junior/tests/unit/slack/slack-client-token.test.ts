import { describe, expect, it } from "vitest";
import {
  getSlackClient,
  runWithSlackInstallationToken,
  SlackActionError,
} from "@/chat/slack/client";
import { runWithWorkspaceTeamId } from "@/chat/slack/workspace-context";
import { useConfig } from "../../fixtures/config";
import { useAppContext } from "../../fixtures/app-context";
import { getAppContext } from "@/app/context";

useAppContext();

describe("getSlackClient token resolution", () => {
  it("uses the ambient destination installation token over the env token", () => {
    useConfig(getAppContext(), { slack: { botToken: "xoxb-env-token" } });

    const token = runWithSlackInstallationToken(
      "xoxb-installation-token",
      () => getSlackClient(getAppContext()).token,
    );

    expect(token).toBe("xoxb-installation-token");
  });

  it("falls back to the env token for single-workspace deployments", () => {
    useConfig(getAppContext(), { slack: { botToken: "xoxb-env-token" } });

    expect(getSlackClient(getAppContext()).token).toBe("xoxb-env-token");
  });

  it("fails a workspace-scoped call when no installation token can be resolved", () => {
    useConfig(
      getAppContext(),
      {},
      { SLACK_BOT_TOKEN: undefined, SLACK_BOT_USER_TOKEN: undefined },
    );

    runWithWorkspaceTeamId("T0OTHERWORKSPACE", () => {
      let caught: unknown;
      try {
        getSlackClient(getAppContext());
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(SlackActionError);
      expect((caught as SlackActionError).code).toBe("missing_token");
      expect((caught as SlackActionError).message).toContain(
        "T0OTHERWORKSPACE",
      );
    });
  });

  it("rejects binding an empty installation token", () => {
    expect(() => runWithSlackInstallationToken("   ", () => "ran")).toThrow(
      SlackActionError,
    );
  });
});
