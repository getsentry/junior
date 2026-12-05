import { describe, expect, it } from "vitest";
import { listScheduledAutomations } from "@/chat/scheduled-automations/tasks";
import { queueSlackApiResponse } from "../../../../msw/handlers/slack-api";
import { conversationsInfoOk } from "../../../../fixtures/slack/factories/api";
import {
  connectMcpTools,
  MCP_TEST_OTHER_VIEWER,
  MCP_TEST_VIEWER,
} from "../../../../fixtures/mcp-http";
import { linkMcpSlackIdentity } from "../../../../fixtures/mcp-tools";
import { useAppContext } from "../../../../fixtures/app-context";

const testApp = useAppContext();

const digest = {
  destination: "<#C123|eng>",
  title: "Weekly digest",
  task: { kind: "instruction", instruction: "Post the weekly issue digest." },
  kind: "scheduled",
  schedule: {
    kind: "recurring",
    frequency: "weekly",
    weekdays: ["monday"],
    time: "09:00",
    timezone: "UTC",
  },
};

describe("createAutomation MCP tool", () => {
  it("creates an Automation in a public channel once per idempotency key", async () => {
    await linkMcpSlackIdentity(testApp(), {
      email: MCP_TEST_VIEWER,
      slackUserId: "U123",
    });
    const call = await connectMcpTools(
      MCP_TEST_VIEWER,
      "automations:write automations:manage",
    );
    // Each call checks the channel again.
    const channel = conversationsInfoOk({ channelId: "C123", isMember: true });
    queueSlackApiResponse("conversations.info", { body: channel });
    queueSlackApiResponse("conversations.info", { body: channel });
    queueSlackApiResponse("conversations.info", { body: channel });

    const created = await call("createAutomation", {
      ...digest,
      idempotencyKey: "digest-1",
    });
    const retried = await call("createAutomation", {
      ...digest,
      idempotencyKey: "digest-1",
    });

    expect(created.isError).toBeFalsy();
    expect(created.structuredContent).toMatchObject({
      kind: "scheduled",
      credentialMode: "system",
      ownedByViewer: true,
      title: "Weekly digest",
      task: digest.task,
    });
    const id = (created.structuredContent as { id: string }).id;
    expect(retried.structuredContent).toMatchObject({ id });
    expect(
      (await listScheduledAutomations(testApp().sql.db())).map(
        (task) => task.id,
      ),
    ).toEqual([id]);

    // A deleted Automation does not come back with its key.
    await call("deleteAutomation", { id });
    const afterDelete = await call("createAutomation", {
      ...digest,
      idempotencyKey: "digest-1",
    });
    expect(afterDelete).toMatchObject({
      isError: true,
      content: [
        {
          type: "text",
          text: "The automation that this request created was deleted. To create another one, send a new request.",
        },
      ],
    });
  });

  it("rejects a Destination that is not a public channel, a missing field, and a viewer with no Slack account", async () => {
    await linkMcpSlackIdentity(testApp(), {
      email: MCP_TEST_VIEWER,
      slackUserId: "U123",
    });
    const call = await connectMcpTools(MCP_TEST_VIEWER, "automations:write");
    const stranger = await connectMcpTools(
      MCP_TEST_OTHER_VIEWER,
      "automations:write",
    );
    queueSlackApiResponse("conversations.info", {
      body: conversationsInfoOk({ channelId: "CPRIVATE", isPrivate: true }),
    });

    const here = await call("createAutomation", {
      ...digest,
      idempotencyKey: "here",
      destination: "current_conversation",
    });
    const hidden = await call("createAutomation", {
      ...digest,
      idempotencyKey: "private",
      destination: "<#CPRIVATE>",
    });
    const noTrigger = await call("createAutomation", {
      ...digest,
      idempotencyKey: "event",
      kind: "event",
    });
    const unlinked = await stranger("createAutomation", {
      ...digest,
      idempotencyKey: "unlinked",
    });

    expect(JSON.stringify(here.content)).toContain("public Slack channel");
    expect(hidden).toMatchObject({
      isError: true,
      content: [
        {
          type: "text",
          text: "Only a public channel can be named as a destination. For a private channel or DM, ask from there.",
        },
      ],
    });
    expect(JSON.stringify(noTrigger.content)).toContain(
      "An event automation needs trigger.",
    );
    expect(JSON.stringify(unlinked.content)).toContain(
      "no linked Slack account",
    );
    expect(await listScheduledAutomations(testApp().sql.db())).toEqual([]);
  });
});
