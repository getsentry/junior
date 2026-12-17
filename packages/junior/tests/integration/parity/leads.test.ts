import { eq } from "drizzle-orm";
import { juniorInboxItems } from "@/db/schema";
import { describe, expect, it } from "vitest";
import { threadDetailReportSchema } from "@/threads/schema/thread";
import { EVENT_MAX_WAIT_MS } from "@/chat/task-execution/mailbox-turn";
import { getLocationConfigurationService } from "@/chat/runtime/thread-state";
import { useAppContext } from "../../fixtures/app-context";
import { slackApiOutbox } from "../../fixtures/slack-api-outbox";
import { TEST_CHANNEL_ID } from "../../fixtures/slack/factories/ids";
import {
  MEMBER_TEXT,
  SPARE_STEPS,
  leadWithWorker,
  releaseQuestion,
  callEach,
  calls,
  resultsIn,
  promptWith,
  startAgent,
} from "../../fixtures/agent-teams";
import {
  heldReply,
  messageTexts,
  type AgentPrompt,
  type AgentStep,
} from "../../fixtures/ai-gateway";
import {
  createEngineFixture,
  ENGINES,
  type Engine,
} from "../../fixtures/engine";

const testApp = useAppContext();
const slackChannel = () =>
  getLocationConfigurationService(testApp(), {
    platform: "slack",
    teamId: "T123",
    channelId: TEST_CHANNEL_ID,
  });
const SETTINGS = [
  "createSpace",
  "removeSpace",
  "updateSpace",
  "setConfiguration",
];

async function replies(
  fixture: Awaited<ReturnType<typeof createEngineFixture>>,
  leadId: string,
) {
  return (await fixture.events(leadId))
    .filter(
      ({ type, payload }) =>
        type === "message" && payload["role"] === "assistant",
    )
    .map(({ payload }) => payload["content"] ?? payload["text"]);
}

async function leadDetail(
  fixture: Awaited<ReturnType<typeof createEngineFixture>>,
  leadId: string,
) {
  const response = await fixture.webRequest(
    "/api/threads/" + encodeURIComponent(leadId),
    {},
  );
  return threadDetailReportSchema.parse(await response.json()).lead;
}

const reply = (text: string) => calls({ name: "reply", arguments: { text } });

const EVENT_WINDOW_SECONDS = EVENT_MAX_WAIT_MS / 1000;

const toolNames = (prompt: AgentPrompt | undefined) =>
  prompt?.tools.map(({ name }) => name);

async function settle(
  fixture: Awaited<ReturnType<typeof createEngineFixture>>,
) {
  await fixture.drain();
  await fixture.advanceTime(EVENT_WINDOW_SECONDS);
  await fixture.drain();
}

async function blockedRelease(
  engine: Engine,
  next: AgentStep | string,
  slackTs?: string,
) {
  const fixture = await createEngineFixture({ engine });
  fixture.model.replyIn(
    "CHILD-RELEASE",
    calls({
      name: "reportBlocked",
      arguments: { missing: "RELEASE-DECISION" },
    }),
    "CHILD-FINISHED",
  );
  fixture.model.replyIn(
    "RELEASE-DECISION",
    calls({
      name: "askUserQuestion",
      arguments: {
        child: "release",
        questions: [releaseQuestion],
      },
    }),
    next,
    reply("The release shipped."),
    ...SPARE_STEPS,
  );
  fixture.model.replyIn("CHILD-FINISHED", reply("The release shipped."));
  fixture.model.reply(
    calls(startAgent({ task: "CHILD-RELEASE", name: "release" })),
    "Private handoff",
    ...SPARE_STEPS,
  );
  const text = "Prepare today's release.";
  if (slackTs) {
    await slackChannel().set({ key: "thread.kind", value: "lead" });
    await fixture.mention({ ts: slackTs, text });
    return { fixture, leadId: fixture.conversationId(slackTs) };
  }
  const { leadId } = await fixture.createLead({ name: "Release" });
  await fixture.webMessage({ text, conversationId: leadId });
  return { fixture, leadId };
}

async function answerRelease(
  fixture: Awaited<ReturnType<typeof createEngineFixture>>,
  leadId: string,
) {
  const [item] = await testApp()
    .sql.db()
    .select()
    .from(juniorInboxItems)
    .where(eq(juniorInboxItems.ownerId, leadId));
  expect(item).toBeDefined();
  const response = await fixture.webRequest(
    "/api/inbox-items/" + item!.id + "/actions",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        action: "submit",
        answer: { values: { q1: ["Ship"] } },
      }),
    },
  );
  expect(response.ok).toBe(true);
}

describe.each(ENGINES)("Leads on %s", { timeout: 120_000 }, (engine) => {
  describe("agent-teams:lead-tool-list", () => {
    it("offers the same limited tools on a member’s Turn and a child’s result", async () => {
      const { fixture } = await leadWithWorker(engine, "LEAD-CHILD-DONE");
      await settle(fixture);

      expect(fixture.sandbox.created()).toBe(0);
      expect(fixture.sandbox.resumed()).toBe(0);
      const prompts = fixture.model.agentPrompts();
      const member = toolNames(promptWith(prompts, MEMBER_TEXT));
      expect(member).toEqual(
        expect.arrayContaining([
          "startAgent",
          "searchTools",
          "executeTool",
          "reply",
          "react",
          "messageAgent",
          "askUserQuestion",
        ]),
      );
      for (const name of [
        "bash",
        "readFile",
        "editFile",
        "writeFile",
        "noReply",
        "reportBlocked",
        "codemode",
      ]) {
        expect(member).not.toContain(name);
      }
      expect(toolNames(promptWith(prompts, "TASK-LEAD"))).toContain("bash");
      expect(toolNames(promptWith(prompts, "LEAD-CHILD-DONE"))).toEqual(member);
    });
  });

  describe("agent-teams:lead-runtime-turn-no-settings", () => {
    it("keeps writes out of the catalog even when the model guesses their names", async () => {
      const { fixture } = await leadWithWorker(
        engine,
        "LEAD-CHILD-DONE",
        callEach([], SETTINGS),
      );
      await settle(fixture);
      const results = resultsIn(
        fixture.model.agentPrompts(),
        "LEAD-CHILD-DONE",
      );
      for (const name of SETTINGS) {
        expect(
          results.some(
            (r) => r.includes(name) && r.includes("not a catalog tool"),
          ),
        ).toBe(true);
      }
    });
  });

  describe("agent-teams:lead-child-runs-as-member", () => {
    it("starts the member's work as a child in the Space that runs as the member", async () => {
      const { fixture, spaceId } = await leadWithWorker(
        engine,
        "LEAD-CHILD-DONE",
      );
      await settle(fixture);

      const child = promptWith(fixture.model.agentPrompts(), "TASK-LEAD");
      expect(messageTexts(child!).join("\n")).toMatch(
        /<actor>\n- user_name: alice\n/,
      );
      const [childId] = [
        ...messageTexts(
          promptWith(fixture.model.agentPrompts(), "LEAD-CHILD-DONE")!,
        )
          .join("\n")
          .matchAll(/<agent-result thread_id="([^"]+)"/g),
      ].map((match) => match[1]);
      const record = (await (
        await fixture.webRequest(
          `/api/threads/${encodeURIComponent(childId!)}`,
          {},
        )
      ).json()) as { space?: { id: string } | null };
      expect(record.space?.id).toBe(spaceId);
    });
  });

  describe("agent-teams:lead-reply-only", () => {
    it("delivers one card and one combined result for the four-service SDK upgrade", async () => {
      const fixture = await createEngineFixture({ engine });
      await slackChannel().set({ key: "thread.kind", value: "lead" });
      const ts = "1712345.020006";
      const result =
        "Three PRs are green and ready for review. #412 ingest-api, #88 billing, and #203 notifier. I skipped search because py-common pins the old SDK.";
      const services = ["ingest-api", "billing", "notifier", "search"];
      fixture.model.replyIn(
        "SEARCH-SKIPPED",
        calls({
          name: "reply",
          arguments: { text: result, done: ["R1"] },
        }),
      );
      fixture.model.replyIn("UPGRADE-ingest-api", "#412 is green.");
      fixture.model.replyIn(
        "UPGRADE-billing",
        calls({
          name: "reportProgress",
          arguments: { message: "Fixing the removed API call" },
        }),
        "#88 is green after a fix.",
      );
      fixture.model.replyIn(
        "UPGRADE-notifier",
        "#203 is green after a flaky check passed on retry.",
      );
      fixture.model.replyIn(
        "UPGRADE-search",
        calls({
          name: "reportBlocked",
          arguments: { missing: "PY-COMMON-PIN" },
        }),
        "SEARCH-SKIPPED",
      );
      fixture.model.replyIn(
        "PY-COMMON-PIN",
        calls({
          name: "askUserQuestion",
          arguments: {
            child: "search",
            questions: [
              {
                question: "Skip search or bump py-common for six repos?",
                header: "Search",
                options: [
                  {
                    label: "Skip search",
                    description: "Leave its pin in place.",
                  },
                  {
                    label: "Bump py-common",
                    description: "Change the shared pin.",
                  },
                ],
              },
            ],
          },
        }),
        "Private waiting text.",
      );
      fixture.model.reply(
        calls(
          ...services.map((name) =>
            startAgent({ name, task: "UPGRADE-" + name }),
          ),
        ),
        "Private plan",
        ...SPARE_STEPS,
      );
      await fixture.mention({
        ts,
        text: "Upgrade sentry-sdk to 3.0 in our four services and get the PRs green.",
      });
      await fixture.drain();
      expect(fixture.slackPosts(ts)).toEqual([]);
      expect(fixture.slackReactionsShown(ts)).toEqual(["eyes"]);
      await settle(fixture);
      const card = "Inbox item: Skip search or bump py-common for six repos?";
      expect(fixture.slackPosts(ts)).toEqual([card]);
      const question = promptWith(
        fixture.model.agentPrompts(),
        "PY-COMMON-PIN",
      );
      const context = messageTexts(question!).join("\n");
      for (const report of ["#412 is green", "#88 is green", "#203 is green"])
        expect(context).toContain(report);
      await fixture.pressSlackButton({
        threadTs: ts,
        actionId: "junior_review_item:choice:0",
      });
      await settle(fixture);
      expect(fixture.slackPosts(ts)).toEqual([card, result]);
      expect(fixture.slackReactionsShown(ts)).toEqual(["white_check_mark"]);
      expect(
        slackApiOutbox.calls("agents.sessions.setStatus").at(-1)?.params[
          "status"
        ],
      ).toBe("active");
    });

    it("keeps a Slack receipt open through child work and posts the explicit answer once", async () => {
      const fixture = await createEngineFixture({ engine });
      await slackChannel().set({ key: "thread.kind", value: "lead" });
      fixture.model.replyIn(
        "SLACK-WORK-DONE",
        reply("Both deploys passed."),
        ...SPARE_STEPS,
      );
      fixture.model.replyIn(
        "SLACK-CHILD-TASK",
        "SLACK-WORK-DONE",
        ...SPARE_STEPS,
      );
      fixture.model.reply(
        calls(startAgent({ task: "SLACK-CHILD-TASK", name: "worker" })),
        reply("I expect both deploys will pass."),
        "Private handoff",
        ...SPARE_STEPS,
      );
      const ts = "1712345.020001";
      const { event, eventId } = await fixture.mention({
        ts,
        text: MEMBER_TEXT,
      });
      await fixture.drain();
      expect(fixture.slackPosts(ts)).toEqual([]);
      expect(fixture.slackReactionsShown(ts)).toEqual(["eyes"]);
      expect(
        slackApiOutbox.calls("agents.sessions.setStatus").at(-1)?.params,
      ).toMatchObject({
        channel_id: TEST_CHANNEL_ID,
        thread_ts: event.ts,
        status: "processing",
      });
      await fixture.advanceTime(EVENT_WINDOW_SECONDS);
      await fixture.drain();
      await fixture.retry(event, eventId);
      await fixture.drain();
      expect(fixture.slackPosts(ts)).toEqual(["Both deploys passed."]);
      expect(slackApiOutbox.calls("assistant.threads.setStatus")).toEqual([]);
      expect(fixture.slackReactionsShown(ts)).toEqual(["white_check_mark"]);
      expect(
        slackApiOutbox.calls("agents.sessions.setStatus").at(-1)?.params[
          "status"
        ],
      ).toBe("active");
    });
    it("suspends a Slack session on a card and keeps the Request open", async () => {
      const fixture = await createEngineFixture({ engine });
      await slackChannel().set({ key: "thread.kind", value: "lead" });
      fixture.model.reply(
        calls({
          name: "askUserQuestion",
          arguments: {
            questions: [
              {
                question: "Where should I deploy?",
                header: "Region",
                options: [
                  { label: "Europe", description: "Deploy to the EU." },
                  { label: "US", description: "Deploy to the US." },
                ],
              },
            ],
          },
        }),
        calls({ name: "react", arguments: { emoji: "👍" } }),
        reply("Choose a region above and I’ll deploy it."),
        "Private waiting text",
        reply("Deployed to Europe."),
        ...SPARE_STEPS,
      );
      const ts = "1712345.020001";
      await fixture.mention({ ts, text: "Deploy the service to a region." });
      await fixture.drain();
      expect(fixture.slackReactionsShown(ts)).toEqual(["eyes"]);
      expect(fixture.slackPosts(ts)).toHaveLength(1);
      const statuses = () =>
        slackApiOutbox
          .calls("agents.sessions.setStatus")
          .map((call) => call.params["status"]);
      expect(statuses().at(-1)).toBe("suspended");
      const sent = statuses().length;
      await fixture.heartbeat();
      await fixture.drain();
      await fixture.heartbeat();
      await fixture.drain();
      expect(statuses().slice(sent)).toEqual(["suspended"]);
      await fixture.advanceTime(45 * 60);
      await fixture.heartbeat();
      await fixture.drain();
      expect(statuses().slice(sent)).toEqual(["suspended", "suspended"]);
      await fixture.pressSlackButton({
        threadTs: ts,
        actionId: "junior_review_item:choice:0",
      });
      await fixture.drain();
      expect(fixture.slackPosts(ts)).toEqual([
        "Inbox item: Where should I deploy?",
        "Deployed to Europe.",
      ]);
      expect(fixture.slackReactionsShown(ts)).toEqual(["white_check_mark"]);
      const detail = await leadDetail(fixture, fixture.conversationId(ts));
      expect(Object.values(detail?.reactions ?? {})).toEqual(["✅"]);
      expect(detail?.statusLine).toBeUndefined();
      expect(
        new Set(
          slackApiOutbox.reactions().map((call) => call.params["timestamp"]),
        ),
      ).toEqual(new Set([fixture.slackTs(ts)]));
    });

    it("returns a Slack card choice to the child, posts one result and clears the receipt", async () => {
      const ts = "1712345.020005";
      const { fixture, leadId } = await blockedRelease(
        engine,
        "Waiting privately",
        ts,
      );
      await settle(fixture);
      expect(fixture.slackPosts(ts)).toEqual(["Inbox item: Ship today?"]);
      expect(fixture.slackReactionsShown(ts)).toEqual(["eyes"]);
      expect(
        slackApiOutbox.calls("agents.sessions.setStatus").at(-1)?.params[
          "status"
        ],
      ).toBe("suspended");
      const before = fixture.model.agentPrompts().length;
      await fixture.pressSlackButton({
        actionId: "junior_review_item:choice:0",
        threadTs: ts,
      });
      await fixture.drain();
      const continued = fixture.model.agentPrompts().slice(before);
      expect(continued).toHaveLength(1);
      expect(toolNames(continued[0])).toContain("bash");
      expect(messageTexts(continued[0]!).join("\n")).toContain("Ship today?");
      expect(fixture.slackPosts(ts)).toHaveLength(1);
      expect(
        slackApiOutbox.calls("agents.sessions.setStatus").at(-1)?.params[
          "status"
        ],
      ).toBe("processing");
      await fixture.advanceTime(EVENT_WINDOW_SECONDS);
      await fixture.drain();
      expect(fixture.slackPosts(ts)).toEqual([
        "Inbox item: Ship today?",
        "The release shipped.",
      ]);
      expect(fixture.slackReactionsShown(ts)).toEqual(["white_check_mark"]);
      expect(
        (await fixture.events(leadId)).filter(
          (event) => event.type === "turn_started",
        ),
      ).toHaveLength(3);
    });

    it("marks a failed Slack request and clears its session even on a rejected model call", async () => {
      const fixture = await createEngineFixture({ engine });
      await slackChannel().set({ key: "thread.kind", value: "lead" });
      fixture.model.reply({
        text: "",
        error: { status: 400, message: "Invalid request" },
      });
      const ts = "1712345.020001";
      await fixture.mention({ ts, text: MEMBER_TEXT });
      await fixture.drain();
      expect(fixture.slackReactionsShown(ts)).toEqual(["x"]);
      expect(fixture.slackPosts(ts)).toEqual([]);
      expect(
        slackApiOutbox.calls("agents.sessions.setStatus").at(-1)?.params[
          "status"
        ],
      ).toBe("active");
    });

    it("starts a new session status only for an accepted follow-up in Slack", async () => {
      const fixture = await createEngineFixture({
        engine,
        experimental: { "passive-routing": true },
      });
      await slackChannel().set({ key: "thread.kind", value: "lead" });
      const ts = "1712345.020001";
      const statuses = () =>
        slackApiOutbox
          .calls("agents.sessions.setStatus")
          .map(({ params }) => params["status"]);
      fixture.model.reply(reply("The deploy finished."));
      await fixture.mention({ ts, text: "Is the deploy done?" });
      await fixture.drain();
      expect(statuses()).toEqual(["processing", "active"]);

      fixture.model.decide({ route: "stay_quiet" });
      await fixture.threadMessage({
        ts: "1712345.020002",
        threadTs: ts,
        text: "Lunch at noon?",
      });
      await fixture.drain();
      expect(statuses()).toEqual(["processing", "active"]);

      fixture.model.decide({ route: "reply" });
      fixture.model.reply(reply("It shipped at 10 AM."));
      const followUp = "1712345.020003";
      await fixture.threadMessage({
        ts: followUp,
        threadTs: ts,
        text: "When did it ship?",
      });
      await fixture.drain();
      expect(fixture.slackPosts(ts)).toEqual([
        "The deploy finished.",
        "It shipped at 10 AM.",
      ]);
      expect(fixture.slackReactionsShown(followUp)).toEqual([
        "white_check_mark",
      ]);
      expect(statuses()).toEqual([
        "processing",
        "active",
        "processing",
        "active",
      ]);
    });

    it("keeps a channel opt-in local to new roots and uses the chosen reaction", async () => {
      const fixture = await createEngineFixture({ engine });
      const channel = slackChannel();
      await channel.set({ key: "thread.kind", value: "lead" });
      const ts = "1712345.020001";
      fixture.model.reply(
        reply("👍"),
        calls({ name: "react", arguments: { emoji: "👍" } }),
        "Private acknowledgment",
        ...SPARE_STEPS,
      );
      await fixture.mention({ ts, text: "Thanks!" });
      await fixture.drain();
      expect(fixture.slackPosts(ts)).toEqual([]);
      expect(fixture.slackReactionsShown(ts)).toEqual(["+1"]);
      await channel.unset("thread.kind");
      fixture.model.replyIn(
        "SECOND-REQUEST",
        "Private draft",
        reply("Checked."),
        ...SPARE_STEPS,
      );
      fixture.model.replyIn("REGULAR-THREAD", "Ordinary answer.");
      await fixture.mention({
        threadTs: ts,
        ts: "1712345.020002",
        text: "SECOND-REQUEST",
      });
      await fixture.drain();
      expect(fixture.slackPosts(ts)).toEqual(["Checked."]);
      await fixture.mention({ ts: "1712345.020003", text: "REGULAR-THREAD" });
      await fixture.drain();
      expect(fixture.slackPosts("1712345.020003")).toEqual([
        "Ordinary answer.",
      ]);
    });
    it("collects a burst of results in one Turn and keeps work open despite a mixed reaction", async () => {
      const fixture = await createEngineFixture({ engine });
      const { leadId } = await fixture.createLead({ name: "Deploys" });
      fixture.model.replyIn(
        "INGEST-GREEN",
        reply("Both are green."),
        ...SPARE_STEPS,
      );
      fixture.model.replyIn("CHECK-INGEST", "INGEST-GREEN", ...SPARE_STEPS);
      fixture.model.replyIn("CHECK-BILLING", "BILLING-GREEN", ...SPARE_STEPS);
      fixture.model.reply(
        calls(
          startAgent({ name: "ingest", task: "CHECK-INGEST" }),
          startAgent({ name: "billing", task: "CHECK-BILLING" }),
          { name: "react", arguments: { emoji: "👍" } },
        ),
        "Private dispatch.",
        ...SPARE_STEPS,
      );
      await fixture.webMessage({ text: MEMBER_TEXT, conversationId: leadId });
      await fixture.drain();
      await fixture.advanceTime(1);
      await fixture.drain();
      expect(await replies(fixture, leadId)).toEqual([]);
      expect(
        Object.values((await leadDetail(fixture, leadId))?.reactions ?? {}),
      ).toEqual(["👀"]);
      await fixture.advanceTime(EVENT_WINDOW_SECONDS);
      await fixture.drain();
      const results = fixture.model
        .agentPrompts()
        .filter((prompt) =>
          messageTexts(prompt).some(
            (text) =>
              text.includes("INGEST-GREEN") || text.includes("BILLING-GREEN"),
          ),
        );
      expect(results).toHaveLength(1);
      const input = messageTexts(results[0]!).join("\n");
      expect(input).toContain("INGEST-GREEN");
      expect(input).toContain("BILLING-GREEN");
      expect(await replies(fixture, leadId)).toEqual(["Both are green."]);
      expect((await leadDetail(fixture, leadId))?.statusLine).toBeUndefined();
    });

    it("tracks the member's second Message when it joins a running Turn", async () => {
      const fixture = await createEngineFixture({ engine });
      const { leadId } = await fixture.createLead({ name: "Deploys" });
      const held = heldReply(calls({ name: "systemTime", arguments: {} }));
      fixture.model.reply(
        held,
        calls({
          name: "reply",
          arguments: { text: "The first deploy passed.", done: ["R1"] },
        }),
        ...SPARE_STEPS,
      );
      await fixture.webMessage({ text: MEMBER_TEXT, conversationId: leadId });
      const joined = held.requested.then(async () => {
        try {
          await fixture.webMessage({
            text: "Also check the second deploy.",
            conversationId: leadId,
          });
        } finally {
          held.release();
        }
      });
      await fixture.drain();
      await joined;
      expect(
        (await fixture.events(leadId)).filter(
          (event) => event.type === "turn_started",
        ),
      ).toHaveLength(1);
      expect(
        messageTexts(fixture.model.agentPrompts().at(-1)!).join("\n"),
      ).toMatch(/R[0-9]+ · open .*Also check the second deploy/);
      expect(
        Object.values((await leadDetail(fixture, leadId))?.reactions ?? {}),
      ).toEqual(["✅", "👀"]);
    });

    it("shows a progress phrase during the Turn and clears it on reply", async () => {
      const fixture = await createEngineFixture({ engine });
      const { leadId } = await fixture.createLead({ name: "Deploys" });
      const held = heldReply(reply("Both checks passed."));
      fixture.model.reply(
        calls({
          name: "reportProgress",
          arguments: { message: "Reviewing the checks" },
        }),
        held,
        ...SPARE_STEPS,
      );
      const during = held.requested.then(async () => {
        try {
          return await leadDetail(fixture, leadId);
        } finally {
          held.release();
        }
      });
      await fixture.webMessage({ text: MEMBER_TEXT, conversationId: leadId });
      await fixture.drain();
      expect((await during)?.statusLine).toBe("Reviewing the checks");
      expect((await leadDetail(fixture, leadId))?.statusLine).toBeUndefined();
      expect(await replies(fixture, leadId)).toEqual(["Both checks passed."]);
    });

    it("keeps starts and internal text private and posts only the requested result", async () => {
      const { fixture, leadId } = await leadWithWorker(
        engine,
        "LEAD-CHILD-DONE",
        reply("Both deploys passed."),
      );
      await settle(fixture);
      expect(await replies(fixture, leadId)).toEqual(["Both deploys passed."]);
      const detail = await leadDetail(fixture, leadId);
      expect(Object.values(detail?.reactions ?? {})).toEqual(["✅"]);
      expect(detail?.statusLine).toBeUndefined();
    });

    it("lets delegated work and an update both end silently", async () => {
      const { fixture, leadId } = await leadWithWorker(
        engine,
        "LEAD-CHILD-DONE",
        " ",
      );
      await settle(fixture);
      expect(await replies(fixture, leadId)).toEqual([]);
      expect(fixture.model.agentPrompts()).toHaveLength(4);
      expect(
        (await fixture.events(leadId)).filter(
          (event) => event.type === "turn_failed",
        ),
      ).toEqual([]);
      const detail = await leadDetail(fixture, leadId);
      expect(Object.values(detail?.reactions ?? {})).toEqual(["👀"]);
      expect(detail?.statusLine).toContain("1 of 1");
      const turn = promptWith(fixture.model.agentPrompts(), "LEAD-CHILD-DONE");
      expect(messageTexts(turn!).join("\n")).toMatch(
        /<requests[^>]*>[\s\S]*R1 · open[\s\S]*worker · done · "LEAD-CHILD-DONE"[\s\S]*<\/requests>/,
      );
    });

    it("keeps separate Requests across Turns and closes only the named work", async () => {
      const fixture = await createEngineFixture({ engine });
      const { leadId } = await fixture.createLead({ name: "Deploys" });
      fixture.model.replyIn("TASK-OTHER", "OTHER-DONE");
      fixture.model.replyIn("OTHER-DONE", "Silent update");
      fixture.model.reply(
        calls(startAgent({ task: "TASK-OTHER", name: "check" })),
        "Silent start",
      );
      await fixture.webMessage({ text: MEMBER_TEXT, conversationId: leadId });
      await settle(fixture);
      fixture.model.reply(
        calls({ name: "react", arguments: { emoji: "🙏" } }),
        "Silent",
      );
      await fixture.webMessage({
        text: "NEW-DECISION thanks",
        conversationId: leadId,
      });
      await fixture.drain();
      const active = await leadDetail(fixture, leadId);
      expect(Object.values(active?.reactions ?? {})).toEqual(["👀"]);
      fixture.model.reply(
        calls({
          name: "reply",
          arguments: { text: "Private stale result", done: ["R99999"] },
        }),
        calls({
          name: "reply",
          arguments: {
            text: "The deploy failed. The environment is unavailable.",
            failed: ["R1"],
          },
        }),
        ...SPARE_STEPS,
      );
      await fixture.webMessage({ text: "IS-IT-DONE", conversationId: leadId });
      await fixture.drain();
      expect(await replies(fixture, leadId)).toEqual([
        "The deploy failed. The environment is unavailable.",
      ]);
      expect(
        Object.values((await leadDetail(fixture, leadId))?.reactions ?? {}),
      ).toEqual(["❌", "👀"]);
    });

    it("keeps a reaction to a second Message when asking about the first", async () => {
      const fixture = await createEngineFixture({ engine });
      const { leadId } = await fixture.createLead({ name: "Deploys" });
      fixture.model.reply("Private notes", "Another private note");
      await fixture.webMessage({
        text: "Prepare a release.",
        conversationId: leadId,
      });
      await fixture.drain();
      fixture.model.reply(
        calls({ name: "react", arguments: { emoji: "🙏" } }),
        calls({
          name: "askUserQuestion",
          arguments: { request: "R1", questions: [releaseQuestion] },
        }),
        "Waiting for the decision.",
        ...SPARE_STEPS,
      );
      await fixture.webMessage({ text: "Thanks!", conversationId: leadId });
      await fixture.drain();
      const detail = await leadDetail(fixture, leadId);
      expect(detail?.statusLine).toBe("Needs your input");
      expect(Object.values(detail?.reactions ?? {})).toEqual(["👀"]);
      const events = await fixture.events(leadId);
      const thanks = events.find(
        ({ type, payload }) =>
          type === "message" && payload["text"] === "Thanks!",
      );
      expect(
        events
          .filter(({ type }) => type === "reaction_added")
          .map(({ payload }) => payload),
      ).toEqual([{ messageId: thanks?.payload["messageId"], emoji: "pray" }]);
      expect(await replies(fixture, leadId)).toEqual([]);
    });

    it("routes a person's card decision to the blocked child without an extra Lead Turn", async () => {
      const { fixture, leadId } = await blockedRelease(engine, "Private note");
      await settle(fixture);
      expect((await leadDetail(fixture, leadId))?.statusLine).toBe(
        "Needs your input",
      );
      const prompt = promptWith(
        fixture.model.agentPrompts(),
        "RELEASE-DECISION",
      );
      expect(messageTexts(prompt!).join("\n")).toMatch(
        /<requests[^>]*>[\s\S]*release · needs_input · "RELEASE-DECISION"[\s\S]*<\/requests>/,
      );
      const before = fixture.model.agentPrompts().length;
      await answerRelease(fixture, leadId);
      await fixture.drain();
      const after = fixture.model.agentPrompts().slice(before);
      expect(after).toHaveLength(1);
      expect(messageTexts(after[0]!).join("\n")).toContain("Ship today?");
      expect(toolNames(after[0])).toContain("bash");
      await settle(fixture);
      expect(await replies(fixture, leadId)).toEqual(["The release shipped."]);
      expect(
        Object.values((await leadDetail(fixture, leadId))?.reactions ?? {}),
      ).toEqual(["✅"]);
    });

    it("gives a child's result to the Lead in its next Turn, not the running one", async () => {
      const held = heldReply(calls({ name: "systemTime", arguments: {} }));
      const { fixture, leadId } = await blockedRelease(engine, held.step);
      const answered = held.requested.then(async () => {
        try {
          await fixture.settleNewWork(() => answerRelease(fixture, leadId));
        } finally {
          held.release();
        }
      });
      await settle(fixture);
      await answered;
      await settle(fixture);
      expect(
        (await fixture.events(leadId)).filter(
          (event) => event.type === "turn_started",
        ),
      ).toHaveLength(3);
      expect(await replies(fixture, leadId)).toEqual(["The release shipped."]);
    });

    it("keeps invalid Request choices private and delivers only the corrected answer", async () => {
      const fixture = await createEngineFixture({ engine });
      const { leadId } = await fixture.createLead({ name: "Deploys" });
      fixture.model.reply(
        calls({
          name: "reply",
          arguments: { text: "Wrong Request", done: ["R99999"] },
        }),
        calls({
          name: "reply",
          arguments: { text: "Ambiguous result", done: ["R1"], failed: ["R1"] },
        }),
        calls(
          { name: "reply", arguments: { text: "First draft" } },
          { name: "reply", arguments: { text: "Second draft" } },
        ),
        reply("Both deploys passed."),
        ...SPARE_STEPS,
      );
      await fixture.webMessage({ text: MEMBER_TEXT, conversationId: leadId });
      await fixture.drain();
      expect(await replies(fixture, leadId)).toEqual(["Both deploys passed."]);
      expect(
        Object.values((await leadDetail(fixture, leadId))?.reactions ?? {}),
      ).toEqual(["✅"]);
    });

    it("reminds once on an empty response to a person", async () => {
      const fixture = await createEngineFixture({ engine });
      const { leadId } = await fixture.createLead({ name: "Deploys" });
      fixture.model.reply(" ", reply("The deploy passed."));
      await fixture.webMessage({ text: MEMBER_TEXT, conversationId: leadId });
      await fixture.drain();
      expect(await replies(fixture, leadId)).toEqual(["The deploy passed."]);
      expect(fixture.model.agentPrompts()).toHaveLength(2);
    });

    it("stops after one reminder without publishing either draft", async () => {
      const fixture = await createEngineFixture({ engine });
      const { leadId } = await fixture.createLead({ name: "Deploys" });
      fixture.model.reply(
        "Private notes",
        "More private notes",
        ...SPARE_STEPS,
      );
      await fixture.webMessage({ text: MEMBER_TEXT, conversationId: leadId });
      await fixture.drain();
      expect(await replies(fixture, leadId)).toEqual([]);
      expect(fixture.model.agentPrompts()).toHaveLength(2);
    });
  });

  describe("agent-teams:lead-stops-children", () => {
    it("clears Slack receipts when a person stops work between Lead Turns", async () => {
      const fixture = await createEngineFixture({ engine });
      await slackChannel().set({ key: "thread.kind", value: "lead" });
      const ts = "1712345.020001";
      fixture.model.replyIn("STOP-WORK", "Done.");
      fixture.model.reply(
        calls(startAgent({ task: "STOP-WORK", name: "check" })),
        "Started.",
        ...SPARE_STEPS,
      );
      await fixture.mention({ ts, text: MEMBER_TEXT });
      await fixture.drain();
      expect(fixture.slackReactionsShown(ts)).toEqual(["eyes"]);
      await fixture.threadMessage({
        threadTs: ts,
        ts: "1712345.020002",
        text: "stop",
      });
      await settle(fixture);
      expect(fixture.slackReactionsShown(ts)).toEqual([]);
      expect(fixture.slackPosts(ts)).toEqual([]);
      expect(slackApiOutbox.calls("assistant.threads.setStatus")).toEqual([]);
      expect(
        slackApiOutbox.calls("agents.sessions.setStatus").at(-1)?.params[
          "status"
        ],
      ).toBe("active");
    });

    it("rolls the child up into the Space, and stops it with the Lead", async () => {
      const held = heldReply("Held.");
      const { fixture, leadId, spaceId } = await leadWithWorker(
        engine,
        held.step,
      );
      const space = async () =>
        (
          (await (await fixture.webRequest("/api/spaces", {})).json()) as {
            spaces: Array<{ id: string; treeState?: string }>;
          }
        ).spaces.find(({ id }) => id === spaceId);
      let working: string | undefined;
      const ran = held.requested.then(async () => {
        working = (await space())?.treeState;
        await fixture.webRequest(
          `/api/threads/${encodeURIComponent(leadId)}/stop`,
          { method: "POST" },
        );
        held.release();
      });
      await fixture.drain();
      await ran;
      await settle(fixture);

      expect(working).toBe("working");
      expect((await space())?.treeState).toBe("stopped");
      expect(await leadDetail(fixture, leadId)).toEqual({ reactions: {} });
      expect(
        fixture.model
          .agentPrompts()
          .filter((prompt) => promptWith([prompt], "TASK-LEAD")),
      ).toHaveLength(1);
    });
  });
});
