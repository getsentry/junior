import type { AppContext } from "@/app/context-types";
import { createSlackSource } from "@sentry/junior-plugin-api";
import { describe, expect, it } from "vitest";
import type { AutomationToolContext } from "@/automations/tool-access";
import { createAutomationTool } from "@/automations/tools/create";
import { storedAutomationDeliveryTarget } from "@/automations/tool-destination";
import { runAutomationNowOperation } from "@/automations/operations/run-automation-now";
import { createAgentOperationTool } from "@/chat/tools/operation";
import type { ToolRuntimeContext } from "@/chat/tool-runtime/types";
import { turnBehavior } from "@/threads/kind-behavior";
import { createUpdateAutomationTool } from "@/automations/tools/update";
import { createSlackCanvasCreateTool } from "@/chat/slack/tools/canvas/create";
import { createSlackCanvasEditTool } from "@/chat/slack/tools/canvas/edit";
import { createSlackCanvasWriteTool } from "@/chat/slack/tools/canvas/write";
import { createSlackChannelJoinTool } from "@/chat/slack/tools/channel-join";
import type { EventCatalog } from "@/chat/events/catalog";
import { filesInfoOk, threadsInfoOk } from "../fixtures/slack/factories/api";
import {
  queueSlackApiError,
  queueSlackApiResponse,
} from "../msw/handlers/slack-api";
import { useAppContext } from "../fixtures/app-context";

const testApp = useAppContext();

const NO_EVENTS: EventCatalog = {};

const NO_STATE = {
  getOperationResult: () => undefined,
  setOperationResult: async () => {},
};

const context: AutomationToolContext = {
  threadId: "slack:TDELIVERY:CHOME",
  destination: { platform: "slack", teamId: "TDELIVERY", channelId: "CHOME" },
  titleModelId: "test-fast-model",
  users: { resolveActor: async () => undefined },
};

function queueSharedChannel(channelId: string, name: string) {
  const body = threadsInfoOk({ channelId, name, isMember: true });
  queueSlackApiResponse("conversations.info", {
    body: { ...body, channel: { ...body.channel, is_ext_shared: true } },
  });
}

describe("Slack channel targets", () => {
  it("counts a move to a Slack Connect channel as world", async () => {
    queueSharedChannel("CEXT", "acme-shared");
    const tool = createUpdateAutomationTool(testApp(), context, NO_EVENTS);

    await expect(
      tool.guardian?.({
        automation_id: "a1",
        destination: "<#CEXT|acme-shared>",
      } as never),
    ).resolves.toEqual({
      target: { ref: "Slack channel #acme-shared", audience: "world" },
    });
  });

  it("gives an update of an Automation that the caller cannot reach no facts", async () => {
    const tool = createUpdateAutomationTool(testApp(), context, NO_EVENTS);

    await expect(
      tool.guardian?.({ automation_id: "a1", title: "Weekly" } as never),
    ).resolves.toBeUndefined();
  });

  it("checks this Conversation's own channel the same way", async () => {
    queueSharedChannel("CHOME", "partner-room");
    const tool = createAutomationTool(testApp(), context, NO_EVENTS);

    const described = await tool.guardian?.({
      title: "Weekly figures",
      instruction: "Post the weekly figures.",
    } as never);

    expect(described?.target).toEqual({
      ref: "this Thread's Slack channel #partner-room",
      audience: "world",
    });
  });

  it("counts a canvas in a Slack Connect channel as world", async () => {
    queueSharedChannel("CHOME", "partner-room");
    const tool = createSlackCanvasCreateTool(
      testApp(),
      { destinationChannelId: "CHOME" } as never,
      NO_STATE,
    );

    await expect(
      tool.guardian?.({ title: "Plan", markdown: "x" }),
    ).resolves.toEqual({
      target: { ref: "Slack channel #partner-room", audience: "world" },
    });
  });

  it("gives a canvas write the audience of the conversations that share it", async () => {
    const write = createSlackCanvasWriteTool(testApp(), NO_STATE);
    const edit = createSlackCanvasEditTool(testApp(), NO_STATE);
    const canvas = "F0PLAN";
    const file = { fileId: canvas, title: "Launch plan" };

    queueSlackApiResponse("files.info", {
      body: filesInfoOk({ ...file, channels: ["CENG"] }),
    });
    queueSlackApiResponse("conversations.info", {
      body: threadsInfoOk({ channelId: "CENG", name: "eng" }),
    });
    await expect(write.guardian?.({ canvas, content: "x" })).resolves.toEqual({
      target: { ref: "Slack canvas Launch plan", audience: "internal" },
    });

    queueSlackApiResponse("files.info", {
      body: filesInfoOk({ ...file, channels: ["CEXT"] }),
    });
    queueSharedChannel("CEXT", "acme-shared");
    await expect(
      edit.guardian?.({ canvas, edits: [{ old_text: "a", new_text: "b" }] }),
    ).resolves.toEqual({
      target: { ref: "Slack canvas Launch plan", audience: "world" },
    });

    queueSlackApiResponse("files.info", {
      body: filesInfoOk({ ...file, ims: ["DEXT"] }),
    });
    queueSharedChannel("DEXT", "partner");
    await expect(write.guardian?.({ canvas, content: "x" })).resolves.toEqual({
      target: { ref: "Slack canvas Launch plan", audience: "world" },
    });

    queueSlackApiResponse("files.info", {
      body: filesInfoOk({ ...file, publicUrlShared: true }),
    });
    await expect(write.guardian?.({ canvas, content: "x" })).resolves.toEqual({
      target: { ref: "Slack canvas Launch plan", audience: "world" },
    });

    queueSlackApiError("files.info", { error: "file_not_found" });
    await expect(write.guardian?.({ canvas, content: "x" })).resolves.toEqual({
      target: { ref: "Slack canvas F0PLAN", audience: "world" },
    });
  });

  it("gives a run of a stored Automation its delivery channels", async () => {
    const home = {
      platform: "slack" as const,
      teamId: "TDELIVERY",
      channelId: "CHOME",
    };
    queueSlackApiResponse("conversations.info", {
      body: threadsInfoOk({ channelId: "CHOME", name: "eng-billing" }),
    });
    await expect(
      storedAutomationDeliveryTarget(testApp(), {
        id: "a1",
        destination: home,
        outcomes: [],
      }),
    ).resolves.toEqual({
      ref: "Automation a1, delivering to Slack channel #eng-billing",
      audience: "internal",
    });

    queueSlackApiResponse("conversations.info", {
      body: threadsInfoOk({ channelId: "CHOME", name: "eng-billing" }),
    });
    queueSharedChannel("CEXT", "acme-shared");
    const shared = await storedAutomationDeliveryTarget(testApp(), {
      id: "a1",
      destination: home,
      outcomes: [
        {
          action: "send_message",
          destination: { ...home, channelId: "CEXT" },
        },
      ],
    });
    expect(shared.audience).toBe("world");
    expect(shared.ref).toContain("#acme-shared");
  });

  it("gives no facts for a run that a person did not start", async () => {
    const tool = createAgentOperationTool(runAutomationNowOperation, {
      app: testApp(),
      threadId: context.threadId,
      destination: context.destination,
      source: createSlackSource({
        teamId: "TDELIVERY",
        channelId: "CHOME",
        visibility: "public",
      }),
      turnTools: turnBehavior({
        kind: "thread",
        hasParent: false,
        personInput: false,
      }).tools,
    } as ToolRuntimeContext<AppContext>);

    await expect(
      tool.guardian?.({ automation_id: "a1" }),
    ).resolves.toBeUndefined();
  });

  it("gives a join the channel's audience", async () => {
    const tool = createSlackChannelJoinTool(testApp(), {
      teamId: "TDELIVERY",
    } as never);
    queueSlackApiResponse("conversations.info", {
      body: threadsInfoOk({ channelId: "CENG", name: "eng" }),
    });
    await expect(tool.guardian?.({ channel_id: "<#CENG>" })).resolves.toEqual({
      target: { ref: "Slack channel #eng", audience: "internal" },
    });

    queueSharedChannel("CEXT", "acme-shared");
    await expect(tool.guardian?.({ channel_id: "<#CEXT>" })).resolves.toEqual({
      target: { ref: "Slack channel #acme-shared", audience: "world" },
    });
  });
});
