import { getAppContext } from "@/app/context";
import { createAutomationTool } from "@/chat/automations/tools/create";
import { createUpdateAutomationTool } from "@/chat/automations/tools/update";
import { createDeleteAutomationTool } from "@/chat/automations/tools/delete";
import { createSearchAutomationsTool } from "@/chat/automations/tools/search";
import { automationToolContext } from "@/chat/automations/tool-access";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import {
  getDispatchRecord,
  markDispatchBlocked,
} from "@/chat/agent-dispatch/store";
import { migrateSchema } from "@/chat/conversations/sql/migrations";
import { ingestEventAutomations } from "@/chat/event-automations/ingest";
import { getEventAutomation } from "@/chat/event-automations/store";
import { buildEventCatalog } from "@/chat/events/runtime-catalog";
import { juniorAutomations } from "@/db/schema/automations";
import {
  changesRequestedEvent,
  context,
  createTask,
  useGitHubEvents,
  execute,
  teamId,
} from "../fixtures/event-automations";
import {
  createConversationWorkQueueTestAdapter,
  type ConversationWorkQueueTestAdapter,
} from "../fixtures/conversation-work";
import { installTestSkills } from "../fixtures/skill-dirs";
import { slackApiOutbox } from "../fixtures/slack-api-outbox";
import {
  createConfiguredJuniorSqlFixture,
  type LocalJuniorSqlFixture,
} from "../fixtures/sql";
import {
  getCapturedSlackApiCalls,
  resetSlackApiMockState,
} from "../msw/handlers/slack-api";

vi.hoisted(() => {
  process.env["JUNIOR_STATE_ADAPTER"] = "memory";
  process.env["JUNIOR_SECRET"] = "event-automation-test-secret";
});

let fixture: LocalJuniorSqlFixture;
let queue: ConversationWorkQueueTestAdapter;

describe("event automation blocking", () => {
  beforeEach(async () => {
    resetSlackApiMockState();
    fixture = createConfiguredJuniorSqlFixture(getAppContext());
    await migrateSchema(fixture.sql);
    queue = createConversationWorkQueueTestAdapter();
    // The automation tools save cards to the creation Conversation.
    await getAppContext().stores.conversations.recordActivity({
      conversationId: "test:event-annotations",
      destination: {
        platform: "local",
        conversationId: "test:event-annotations",
      },
      source: "local",
      nowMs: Date.now(),
    });
    await useGitHubEvents();
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await fixture.sql
      .db()
      .delete(juniorAutomations)
      .where(eq(juniorAutomations.teamId, teamId));
    await fixture.close();
    vi.restoreAllMocks();
  });

  it("blocks an event automation after a blocked run and tells its creator once", async () => {
    const { automation } = await createTask(
      getAppContext(),
      "Add the release-train label.",
      undefined,
      undefined,
      undefined,
      "creator",
    );
    const reason = "This run needs a connected github account.";
    const db = fixture.sql.db();
    const read = async () => (await getEventAutomation(db, automation.id))!;
    // The creator resumes or pauses it from chat.
    const setStatus = (status: "active" | "paused") =>
      execute(
        createUpdateAutomationTool(
          getAppContext(),
          automationToolContext(context(getAppContext())),
          buildEventCatalog(getAppContext()),
        ),
        {
          automation_id: automation.id,
          status,
        },
      );
    const ingest = (eventKey: string) =>
      ingestEventAutomations(getAppContext(), changesRequestedEvent(eventKey), {
        queue,
        teamId,
      });
    // The work owner blocks the dispatch when a run cannot get authorization.
    const blockRun = (index: number) =>
      markDispatchBlocked(
        getAppContext(),
        queue
          .sentRecords()
          [index]!.conversationId.replace(/^agent-dispatch:/, ""),
        reason,
      );

    expect(await ingest("github:blocked-1")).toEqual({ dispatched: 1 });
    // A redelivered block must not notify the creator again.
    await blockRun(0);
    await blockRun(0);

    // Nothing posts to the Destination. The creator gets one private notice.
    expect(
      getCapturedSlackApiCalls("conversations.open").map(
        ({ params }) => params["users"],
      ),
    ).toEqual(["U123"]);
    expect(
      slackApiOutbox.messages().map(({ params }) => ({
        channel: params["channel"],
        text: params["text"],
      })),
    ).toEqual([
      {
        channel: expect.stringMatching(/^D/),
        text: expect.stringContaining(reason),
      },
    ]);
    expect(await read()).toMatchObject({
      status: "blocked",
      statusReason: reason,
    });
    expect(await ingest("github:blocked-2")).toEqual({ dispatched: 0 });

    // Another person in the channel cannot resume it.
    await expect(
      execute(
        createUpdateAutomationTool(
          getAppContext(),
          automationToolContext(context(getAppContext(), "U999")),
          buildEventCatalog(getAppContext()),
        ),
        {
          automation_id: automation.id,
          status: "active",
        },
      ),
    ).rejects.toThrow("Only the creator");
    expect(await read()).toMatchObject({ status: "blocked" });

    await setStatus("active");
    expect(await read()).toMatchObject({ status: "active" });
    expect(await read()).not.toHaveProperty("statusReason");
    expect(await ingest("github:blocked-3")).toEqual({ dispatched: 1 });

    // The creator pauses it while that run is in flight. The run blocks, so
    // the reason stays and resume returns the automation to blocked.
    await setStatus("paused");
    await blockRun(1);
    expect(await read()).toMatchObject({
      status: "paused",
      statusReason: reason,
    });
    // The dashboard shows paused, so no second notice says blocked.
    expect(getCapturedSlackApiCalls("conversations.open")).toHaveLength(1);
    await expect(setStatus("active")).resolves.toMatchObject({
      automation: { status: "blocked", status_reason: reason },
    });
    expect(await read()).toMatchObject({
      status: "blocked",
      statusReason: reason,
    });
  });

  it("runs the chosen skill and blocks when it is no longer installed", async () => {
    let removeSkills: (() => Promise<void>) | undefined = (
      await installTestSkills(getAppContext(), [
        {
          name: "release-check",
          description: "Check the release.",
          body: "Check the release.",
          disableModelInvocation: true,
        },
      ])
    ).remove;
    try {
      const create = (skill: string, fields: Record<string, string> = {}) =>
        execute(
          createAutomationTool(
            getAppContext(),
            automationToolContext(context(getAppContext())),
            buildEventCatalog(getAppContext()),
          ),
          {
            skill,
            ...fields,
            outcomes: [],
            trigger: {
              type: "event",
              namespace: "github",
              label: "GitHub PR getsentry/junior#1174",
              events: ["pull_request.review.changes_requested"],
              match: { repo: "getsentry/junior", pull_request: 1174 },
            },
          },
          `skill-create-${skill}`,
        ) as Promise<{ automation: { id: string } }>;
      // One rejection names every problem, so one more call can fix them.
      await expect(
        create("release-check", {
          instruction: "Post the review summary in this channel.",
          context: "Only check getsentry/junior.",
        }),
      ).rejects.toThrow(
        'Set instruction or skill, not both. Context goes only with a skill: for an instruction, drop skill and context and put everything in the instruction. The run does not see this conversation, and its outcomes already set where it posts. Remove "this channel"',
      );
      await expect(create("unknown-check")).rejects.toThrow(
        "The skill unknown-check is not installed.",
      );
      const { automation } = await create("release-check");
      const tools = automationToolContext(context(getAppContext()));
      const update = (input: Record<string, unknown>) =>
        execute(
          createUpdateAutomationTool(
            getAppContext(),
            tools,
            buildEventCatalog(getAppContext()),
          ),
          {
            automation_id: automation.id,
            ...input,
          },
        );
      const search = (skill: string) =>
        execute(
          createSearchAutomationsTool(
            getAppContext(),
            tools,
            buildEventCatalog(getAppContext()),
          ),
          {
            skill,
          },
        ) as Promise<{
          automations: Array<{ id: string; task: unknown }>;
        }>;
      await update({ context: "Only check getsentry/junior." });
      expect((await search("release-check")).automations).toMatchObject([
        {
          id: automation.id,
          task: {
            kind: "skill",
            skill: "release-check",
            context: "Only check getsentry/junior.",
          },
        },
      ]);
      expect((await search("other-check")).automations).toEqual([]);
      const db = fixture.sql.db();
      const read = async () => (await getEventAutomation(db, automation.id))!;
      const ingest = (eventKey: string) =>
        ingestEventAutomations(
          getAppContext(),
          changesRequestedEvent(eventKey),
          {
            queue,
            teamId,
          },
        );

      expect(await ingest("github:skill-1")).toEqual({ dispatched: 1 });
      const dispatchId = queue
        .sentRecords()[0]!
        .conversationId.replace(/^agent-dispatch:/, "");
      await expect(
        getDispatchRecord(getAppContext(), dispatchId),
      ).resolves.toMatchObject({
        skill: "release-check",
      });

      await removeSkills();
      removeSkills = undefined;
      expect(await ingest("github:skill-2")).toEqual({ dispatched: 0 });
      expect(await read()).toMatchObject({
        status: "blocked",
        statusReason:
          "The skill release-check is no longer installed. Choose another skill or switch to an instruction.",
      });
      expect(getCapturedSlackApiCalls("conversations.open")).toHaveLength(1);

      // An instruction replaces the skill and its context.
      await update({
        instruction: "Add the release-train label.",
        status: "active",
      });
      const resumed = await read();
      expect(resumed).toMatchObject({
        status: "active",
        task: {
          kind: "instruction",
          instruction: "Add the release-train label.",
        },
      });
      expect(resumed.task).not.toHaveProperty("skill");
      await expect(update({ context: "Only main." })).rejects.toThrow(
        "Context goes only with a skill.",
      );
      expect(await ingest("github:skill-3")).toEqual({ dispatched: 1 });
    } finally {
      await removeSkills?.();
    }
  });

  it("limits runs for each event automation, not for its trigger", async () => {
    const { automation } = await createTask(
      getAppContext(),
      "Add the release-train label.",
    );
    const db = fixture.sql.db();
    const ingest = (eventKey: string, nowMs: number) =>
      ingestEventAutomations(getAppContext(), changesRequestedEvent(eventKey), {
        nowMs,
        queue,
        teamId,
      });
    const maxRuns = getAppContext().config.bot.maxEventAutomationRuns;
    const fill = async (prefix: string, count: number, nowMs: number) => {
      for (let index = 0; index < count; index += 1) {
        expect(await ingest(`${prefix}-${index}`, nowMs)).toEqual({
          dispatched: 1,
        });
      }
    };

    const firstWindowMs = Date.now();
    await fill("github:burst", maxRuns, firstWindowMs);
    // A provider retry of a counted Event does not count again.
    expect(await ingest("github:burst-0", firstWindowMs)).toEqual({
      dispatched: 0,
    });
    expect(await getEventAutomation(db, automation.id)).toMatchObject({
      status: "active",
    });

    // Old runs leave the rolling window.
    const nextWindowMs =
      firstWindowMs + getAppContext().config.bot.eventAutomationRunWindowMs + 1;
    await fill("github:next", maxRuns, nextWindowMs);

    // A second automation on the same trigger has its own count.
    const { automation: sibling } = await createTask(
      getAppContext(),
      "Post a summary.",
      "sibling-call",
    );
    expect(await ingest("github:over", nextWindowMs)).toEqual({
      dispatched: 1,
    });
    expect(await getEventAutomation(db, automation.id)).toMatchObject({
      status: "blocked",
      statusReason: expect.stringContaining(
        `limit of ${maxRuns} runs per minute`,
      ),
    });
    expect(await getEventAutomation(db, sibling.id)).toMatchObject({
      status: "active",
    });
    // The creator gets one private notice.
    expect(getCapturedSlackApiCalls("conversations.open")).toHaveLength(1);

    // Resume clears the count, so the next Event runs at once.
    await execute(
      createUpdateAutomationTool(
        getAppContext(),
        automationToolContext(context(getAppContext())),
        buildEventCatalog(getAppContext()),
      ),
      {
        automation_id: automation.id,
        status: "active",
      },
    );
    expect(await ingest("github:after-resume", nextWindowMs)).toEqual({
      dispatched: 2,
    });

    // Recreating a deleted automation also starts a new window.
    const remove = (automationId: string) =>
      execute(
        createDeleteAutomationTool(
          getAppContext(),
          automationToolContext(context(getAppContext())),
          buildEventCatalog(getAppContext()),
        ),
        {
          automation_id: automationId,
        },
      );
    await remove(sibling.id);
    await fill("github:refill", maxRuns - 1, nextWindowMs);
    await remove(automation.id);
    const { automation: revived } = await createTask(
      getAppContext(),
      "Add the release-train label.",
    );
    expect(revived.id).toBe(automation.id);
    expect(await ingest("github:after-revive", nextWindowMs)).toEqual({
      dispatched: 1,
    });
    // Filling the window takes about three times the cap in sequential ingests.
  }, 30_000);

  it("counts each event once, however many resources it is published for", async () => {
    const { automation } = (await execute(
      createAutomationTool(
        getAppContext(),
        automationToolContext(context(getAppContext())),
        buildEventCatalog(getAppContext()),
      ),
      {
        instruction: "Summarize the failed deployment.",
        trigger: {
          type: "event",
          namespace: "github",
          label: "Failed deployments",
          events: ["deployment.failed"],
        },
      },
      "any-deployment",
    )) as { automation: { id: string } };
    // A trigger with no identifier gets every copy of an event. Repeated
    // copies must not fill the run list and block it early.
    const copies = 12;
    const occur = async (eventKey: string, nowMs: number) => {
      let dispatched = 0;
      for (let index = 0; index < copies; index += 1) {
        const result = await ingestEventAutomations(
          getAppContext(),
          {
            eventKey,
            eventType: "deployment.failed",
            occurredAtMs: nowMs,
            namespace: "github",
            identifier: `deployment-source:getsentry/repo-${index}:abc`,
            trustedSummary: "A deployment failed.",
          },
          { nowMs, queue, teamId },
        );
        dispatched += result.dispatched;
      }
      return dispatched;
    };
    const nowMs = Date.now();
    for (
      let index = 0;
      index < getAppContext().config.bot.maxEventAutomationRuns;
      index += 1
    ) {
      expect(await occur(`github:deploy-${index}`, nowMs)).toBe(1);
    }
    const db = fixture.sql.db();
    expect(await getEventAutomation(db, automation.id)).toMatchObject({
      status: "active",
    });
    // The limit is the same as for a trigger with an identifier.
    expect(await occur("github:deploy-over", nowMs)).toBe(0);
    expect(await getEventAutomation(db, automation.id)).toMatchObject({
      status: "blocked",
    });
  }, 30_000);
});
