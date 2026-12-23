import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import * as z from "zod";
import { getEventAutomation } from "@/automations/events/store";
import { juniorAutomations } from "@/db/schema";
import {
  heldReply,
  type AgentPrompt,
  type AgentStep,
} from "../fixtures/ai-gateway";
import { useAppContext } from "../fixtures/app-context";
import {
  DEPLOY_NAMESPACE,
  deliverDeploy,
  deployEventsPlugin,
  type DeployDelivery,
} from "../fixtures/deploy-events-plugin";
import { createEngineFixture } from "../fixtures/engine";
import { TEST_DM_CHANNEL_ID } from "../fixtures/slack/factories/ids";

const testApp = useAppContext();

const NO_REPLY: AgentStep = {
  text: "",
  toolCalls: [{ name: "noReply", arguments: {} }],
};

const call = (
  name: string,
  args: Record<string, unknown> | (() => Record<string, unknown>),
): AgentStep => ({
  text: "",
  toolCalls: [
    {
      name: "executeTool",
      arguments: () => ({
        tool_name: name,
        arguments: typeof args === "function" ? args() : args,
      }),
    },
  ],
});

const createOnDeploys = (
  instruction: string,
  trigger: Record<string, unknown> = {},
) =>
  call("createAutomation", {
    instruction,
    outcomes: [],
    trigger: {
      type: "event",
      namespace: DEPLOY_NAMESPACE,
      label: "Deploys",
      events: ["deploy.finished"],
      ...trigger,
    },
  });

function firstResult(prompt: AgentPrompt | undefined): unknown {
  const last = prompt?.messages.at(-1);
  if (!last || typeof last.content === "string") return undefined;
  const block = last.content.find((part) => part["type"] === "tool_result");
  const content = String(block?.["content"]);
  try {
    return JSON.parse(content);
  } catch {
    return content;
  }
}

const idSchema = z.object({ automation: z.object({ id: z.string() }) });

function createdIds(prompts: readonly AgentPrompt[]): string[] {
  return prompts.flatMap((prompt) => {
    const parsed = idSchema.safeParse(firstResult(prompt));
    return parsed.success ? [parsed.data.automation.id] : [];
  });
}

describe("Event Automations", { timeout: 60_000 }, () => {
  describe("product-features:auto-create-event-automation", () => {
    it("searches without creating, saves filters in event-data case, and refuses events the plugin did not register", async () => {
      const fixture = await createEngineFixture({
        plugins: [deployEventsPlugin],
      });
      fixture.model.reply(
        call("searchEventTypes", { query: "deploy" }),
        call("searchAutomations", {}),
        createOnDeploys("Summarize the deploy.", {
          events: ["message.posted"],
        }),
        createOnDeploys("Summarize the deploy.", {
          events: ["deploy.finished", "deploy.failed"],
          match: { environment: "PROD" },
        }),
        "Created.",
      );
      await fixture.mention({ text: "tell me about prod deploys", ts: "t" });
      await fixture.drain();
      fixture.model.reply(NO_REPLY);
      await deliverDeploy(fixture, {
        key: "deploy-1",
        eventType: "deploy.failed",
        environment: "prod",
        scopes: ["deploy-1"],
      });
      await deliverDeploy(fixture, {
        key: "deploy-2",
        eventType: "deploy.finished",
        environment: "staging",
        scopes: ["deploy-2"],
      });

      const results = fixture.model.agentPrompts().slice(1, 5).map(firstResult);
      expect(results[0]).toMatchObject({
        resource_types: [
          {
            namespace: DEPLOY_NAMESPACE,
            type: "deploy",
            supported_events: expect.arrayContaining([
              "deploy.finished",
              "deploy.failed",
            ]),
          },
        ],
      });
      expect(results[1]).toMatchObject({ automations: [] });
      expect(results[2]).toEqual(
        expect.stringMatching(
          /"message\.posted" is not an event for this source/,
        ),
      );
      expect(results[3]).toMatchObject({
        automation: {
          trigger: {
            events: expect.arrayContaining([
              "deploy.finished",
              "deploy.failed",
            ]),
            match: { environment: "prod" },
          },
        },
      });
      expect(fixture.model.agentRequests()).toBe(6);
      const [id] = createdIds(fixture.model.agentPrompts());
      expect(await fixture.automationRuns(id!)).toHaveLength(1);
    });
  });

  describe("product-features:auto-event-fanout-dedupe", () => {
    it("runs each matching Automation once per Event, however many copies or deliveries, in the bot's workspace only", async () => {
      const fixture = await createEngineFixture({
        plugins: [deployEventsPlugin],
      });
      fixture.model.reply(
        createOnDeploys("Summarize the deploy."),
        createOnDeploys("Post the deploy notes."),
        createOnDeploys("Tell the other workspace."),
        "Created.",
      );
      await fixture.mention({ text: "watch deploys", ts: "create" });
      await fixture.drain();
      const [summary, notes, other] = createdIds(fixture.model.agentPrompts());
      await testApp()
        .sql.db()
        .update(juniorAutomations)
        .set({ teamId: "TOTHER" })
        .where(eq(juniorAutomations.id, other!));
      fixture.model.reply(NO_REPLY, NO_REPLY);
      const delivery: DeployDelivery = {
        key: "deploy-7",
        eventType: "deploy.finished",
        environment: "prod",
        scopes: ["deploy-7", "service-web"],
      };
      await deliverDeploy(fixture, delivery);
      await deliverDeploy(fixture, delivery);

      expect(fixture.model.agentRequests()).toBe(6);
      expect(await fixture.automationRuns(summary!)).toHaveLength(1);
      expect(await fixture.automationRuns(notes!)).toHaveLength(1);
      expect(await fixture.automationRuns(other!)).toEqual([]);
      const threads = [
        ...(await fixture.automationRunThreads(summary!)),
        ...(await fixture.automationRunThreads(notes!)),
      ];
      expect(new Set(threads).size).toBe(2);
    });
  });

  describe("product-features:auto-event-run-limit-blocks", () => {
    it("blocks only the Automation past its run limit, tells its creator, and runs it again after resume", async () => {
      const fixture = await createEngineFixture({
        plugins: [deployEventsPlugin],
        limits: { eventAutomationRunLimit: { maxRuns: 2 } },
      });
      const deliver = async (key: string) =>
        await deliverDeploy(fixture, {
          key,
          eventType: "deploy.finished",
          environment: "prod",
          scopes: [key],
        });
      fixture.model.reply(createOnDeploys("Summarize the deploy."), "Created.");
      await fixture.mention({ text: "watch deploys", ts: "create" });
      await fixture.drain();
      const [limited] = createdIds(fixture.model.agentPrompts());
      fixture.model.reply(NO_REPLY, NO_REPLY);
      await deliver("deploy-1");
      await deliver("deploy-2");
      fixture.model.reply(
        createOnDeploys("Post the deploy notes."),
        "Created.",
      );
      await fixture.mention({ text: "also post notes", ts: "sibling" });
      await fixture.drain();
      const [, sibling] = createdIds(fixture.model.agentPrompts());
      fixture.model.reply(NO_REPLY);
      await deliver("deploy-3");
      const db = testApp().sql.db();
      const blocked = await getEventAutomation(db, limited!);
      const siblingAfter = await getEventAutomation(db, sibling!);
      const notices = fixture
        .slackMessages()
        .filter(({ channel }) => channel === TEST_DM_CHANNEL_ID);
      fixture.model.reply(
        call("updateAutomation", {
          automation_id: limited,
          status: "active",
        }),
        "Resumed.",
        NO_REPLY,
        NO_REPLY,
      );
      await fixture.mention({ text: "resume it", ts: "resume" });
      await fixture.drain();
      await deliver("deploy-4");

      expect(blocked).toMatchObject({
        status: "blocked",
        statusReason: expect.stringContaining("limit of 2 runs per minute"),
      });
      expect(siblingAfter).toMatchObject({ status: "active" });
      expect(notices).toEqual([
        expect.objectContaining({
          text: expect.stringContaining("limit of 2 runs per minute"),
        }),
      ]);
      expect(fixture.model.agentRequests()).toBe(11);
      expect(await fixture.automationRuns(limited!)).toHaveLength(3);
      expect(await fixture.automationRuns(sibling!)).toHaveLength(2);
    });
  });

  describe("product-features:auto-run-stopped", () => {
    it("ends the run of an Event Automation when a person stops it", async () => {
      const fixture = await createEngineFixture({
        plugins: [deployEventsPlugin],
      });
      fixture.model.reply(createOnDeploys("Summarize the deploy."), "Created.");
      await fixture.mention({ text: "watch deploys", ts: "create" });
      await fixture.drain();
      const [id] = createdIds(fixture.model.agentPrompts());
      const held = heldReply(NO_REPLY);
      fixture.model.reply(held);
      const delivered = deliverDeploy(fixture, {
        key: "deploy-1",
        eventType: "deploy.finished",
        environment: "prod",
        scopes: ["deploy-1"],
      });
      await held.requested;
      await fixture.stopAutomationRun(id!);
      await delivered;

      expect(await fixture.automationRuns(id!)).toEqual([
        { status: "stopped", resultMessageTs: null, errorMessage: null },
      ]);
    });
  });
});
