import {
  claimDueScheduledRun,
  advanceScheduledAutomationAfterRun,
  markScheduledRunFailed,
} from "@/chat/scheduled-automations/runs";
import { describe, expect, test } from "vitest";
import {
  readScheduledAutomation,
  saveScheduledAutomation,
} from "@/chat/scheduled-automations/tasks";
import { recordAutomationExecution } from "@/chat/automations/execution-stats";
import { getInboxItem, insertInboxItem } from "@/chat/inbox-items/store";
import { setupAutomationEditApi as setup } from "../../fixtures/automation-edit-api";
import { useAppContext } from "../../fixtures/app-context";

const testApp = useAppContext();

describe("Automation lifecycle API", () => {
  test.each(["scheduled", "event"] as const)(
    "lets public readers pause and delete %s work without using creator credentials",
    async (kind) => {
      const { app, fixture, id, url, read, patch, lifecycle } = await setup(
        testApp(),
        kind,
      );
      try {
        if (kind === "scheduled") {
          const task = (await readScheduledAutomation(testApp().sql.db(), id))!;
          await saveScheduledAutomation(testApp(), testApp().sql.db(), {
            ...task,
            status: "active",
            statusReason: undefined,
            nextRunAtMs: Date.now() - 1000,
          });
        }
        await recordAutomationExecution(testApp(), id, {
          executionId: "past-failure",
          status: "failed",
          nowMs: Date.now() - 5000,
        });
        const initial = await read();
        expect(
          (await lifecycle("pause", initial.revision, "foreign@example.com"))
            .status,
        ).toBe(404);
        // Anyone who can read a public Automation can pause it.
        expect(
          (await lifecycle("pause", initial.revision, "reader@example.com"))
            .status,
        ).toBe(200);
        const paused = await read();
        expect(paused).toMatchObject({
          status: "paused",
          credentialMode: "creator",
          outcomes: initial.outcomes,
        });
        expect(
          (
            await patch({
              kind,
              revision: initial.revision,
              task: { kind: "instruction", instruction: "Stale edit" },
            })
          ).status,
        ).toBe(409);
        const listed = await app.request("/api/automations?state=paused");
        expect(await listed.json()).toMatchObject({
          total: 1,
          automations: [{ id, status: "paused" }],
        });
        expect(
          await (await app.request("/api/automations?scope=attention")).json(),
        ).toMatchObject({ total: 0 });
        expect(
          await (await app.request(`${url}/executions`)).json(),
        ).toMatchObject({
          executions: [{ executionId: "past-failure", status: "failed" }],
        });
        // Only the creator can restart work that uses their credentials.
        const readerResume = await lifecycle(
          "resume",
          paused.revision,
          "reader@example.com",
        );
        expect(readerResume.status).toBe(400);
        expect(await readerResume.json()).toMatchObject({
          fields: { credentialMode: expect.any(Array) },
        });
        expect((await lifecycle("resume", paused.revision)).status).toBe(200);
        const resumed = await read();
        expect(resumed).toMatchObject({
          status: "active",
          credentialMode: initial.credentialMode,
          outcomes: initial.outcomes,
          id,
        });
        // Lifecycle changes are not definition changes.
        expect(
          await (await app.request(`${url}/versions`)).json(),
        ).toMatchObject({ versions: [{ version: 1 }] });
        // A run of the Automation asked a person something.
        const runConversationId = "slack:T123:U123:edit";
        await recordAutomationExecution(testApp(), id, {
          conversationId: runConversationId,
          executionId: "asked",
        });
        const item = await insertInboxItem(testApp(), testApp().sql.db(), {
          owner: { id: runConversationId, kind: "conversation" },
          assignedToEveryone: false,
          assigneeUserIds: [],
          body: "The digest is empty this week.",
          conversationIds: [],
          kind: "action",
          nowMs: Date.now(),
          subject: { id: "digest:empty", kind: "question" },
          request: {
            question: "Post an empty digest?",
            fields: [{ id: "note", kind: "text", label: "Note" }],
          },
          title: "Post an empty digest?",
        });
        // A public reader can also delete it.
        expect(
          (
            await app.request(url, {
              method: "DELETE",
              headers: { "test-viewer": "reader@example.com" },
            })
          ).status,
        ).toBe(200);
        expect((await app.request(`${url}/edit`)).status).toBe(404);
        // No run can act on the question now, so it closes. The row stays.
        expect(await getInboxItem(testApp().sql.db(), item!.id)).toMatchObject({
          closeReason: "Automation deleted",
          status: "dismissed",
        });
      } finally {
        await fixture.close();
      }
    },
  );

  test("resumes future schedule times without restarting completed work", async () => {
    const { fixture, id, read, lifecycle } = await setup(
      testApp(),
      "scheduled",
    );
    try {
      const task = (await readScheduledAutomation(testApp().sql.db(), id))!;
      await saveScheduledAutomation(testApp(), testApp().sql.db(), {
        ...task,
        status: "active",
        statusReason: undefined,
        nextRunAtMs: Date.now() - 1000,
      });
      // Use a real claim to cover work that started before pause.
      const run = (await claimDueScheduledRun(testApp(), testApp().sql.db(), {
        nowMs: Date.now(),
      }))!;
      expect(run).toMatchObject({ taskId: id });
      expect((await lifecycle("pause")).status).toBe(200);
      expect(
        await claimDueScheduledRun(testApp(), testApp().sql.db(), {
          nowMs: Date.now(),
        }),
      ).toBeUndefined();
      await markScheduledRunFailed(testApp(), testApp().sql.db(), {
        runId: run.id,
        completedAtMs: Date.now(),
        errorMessage: "Run failed after pause",
      });
      await advanceScheduledAutomationAfterRun(testApp(), testApp().sql.db(), {
        nowMs: Date.now(),
        status: "failed",
        run,
      });
      expect((await read()).status).toBe("paused");
      expect((await lifecycle("resume")).status).toBe(200);
      const resumed = (await readScheduledAutomation(testApp().sql.db(), id))!;
      expect(resumed.nextRunAtMs).toBeGreaterThan(Date.now());
      expect(
        await claimDueScheduledRun(testApp(), testApp().sql.db(), {
          nowMs: Date.now(),
        }),
      ).toBeUndefined();
      expect(
        await claimDueScheduledRun(testApp(), testApp().sql.db(), {
          nowMs: resumed.nextRunAtMs!,
        }),
      ).toMatchObject({ taskId: id });
      await saveScheduledAutomation(testApp(), testApp().sql.db(), {
        ...resumed,
        status: "completed",
        nextRunAtMs: undefined,
      });
      expect((await lifecycle("resume")).status).toBe(400);
    } finally {
      await fixture.close();
    }
  });

  test("runs only an active scheduled Automation now", async () => {
    const { app, fixture, url } = await setup(testApp(), "event");
    try {
      const run = (viewer: string) =>
        app.request(`${url}/run`, {
          method: "POST",
          headers: { "test-viewer": viewer },
        });
      expect((await run("foreign@example.com")).status).toBe(404);
      const event = await run("creator@example.com");
      expect(event.status).toBe(400);
      expect(await event.json()).toMatchObject({ code: "invalid_edit" });
    } finally {
      await fixture.close();
    }
  });

  test("keeps blocked requirements through pause and refuses to replay a missed one-off", async () => {
    const { fixture, id, read, lifecycle } = await setup(
      testApp(),
      "scheduled",
    );
    try {
      expect((await lifecycle("pause")).status).toBe(200);
      expect((await lifecycle("resume")).status).toBe(200);
      expect(
        await readScheduledAutomation(testApp().sql.db(), id),
      ).toMatchObject({
        status: "blocked",
        statusReason: "Missing credentials",
      });
      expect((await lifecycle("resume")).status).toBe(200);
      const task = (await readScheduledAutomation(testApp().sql.db(), id))!;
      await saveScheduledAutomation(testApp(), testApp().sql.db(), {
        ...task,
        status: "paused",
        nextRunAtMs: Date.now() - 1000,
        schedule: {
          kind: "one_off",
          description: "Yesterday",
          timezone: "UTC",
        },
      });
      const result = await lifecycle("resume");
      expect(result.status).toBe(400);
      expect(await result.json()).toMatchObject({
        fields: { schedule: expect.any(Array) },
      });
      expect((await read()).status).toBe("paused");
    } finally {
      await fixture.close();
    }
  });
});
