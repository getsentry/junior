import { describe, expect, it } from "vitest";
import {
  getSlackClient,
  runWithSlackInstallationToken,
} from "@/chat/slack/client";
import { SlackActionError } from "@/chat/slack-format/action-error";
import { runWithWorkspaceTeamId } from "@/chat/slack/workspace-context";
import { useConfig } from "../../fixtures/config";
import { useAppContext } from "../../fixtures/app-context";

const testApp = useAppContext();

describe("getSlackClient token resolution", () => {
  it("uses the ambient destination installation token over the env token", () => {
    const configured = useConfig(testApp(), {
      slack: { botToken: "xoxb-env-token" },
    });

    const token = runWithSlackInstallationToken(
      "xoxb-installation-token",
      () => getSlackClient(configured).token,
    );

    expect(token).toBe("xoxb-installation-token");
  });

  it("falls back to the env token for single-workspace deployments", () => {
    const configured = useConfig(testApp(), {
      slack: { botToken: "xoxb-env-token" },
    });

    expect(getSlackClient(configured).token).toBe("xoxb-env-token");
  });

  it("fails a workspace-scoped call when no installation token can be resolved", () => {
    const configured = useConfig(
      testApp(),
      {},
      { SLACK_BOT_TOKEN: undefined, SLACK_BOT_USER_TOKEN: undefined },
    );

    runWithWorkspaceTeamId("T0OTHERWORKSPACE", () => {
      let caught: unknown;
      try {
        getSlackClient(configured);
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
