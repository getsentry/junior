import type { Page } from "@playwright/test";
import {
  automationEditSchema,
  type AutomationEdit,
} from "@sentry/junior/api/schema";
import { automationReport } from "./automation-fixture";

/** Supply exact edit values while the shared fixture owns list and public reads. */
export async function mockAutomationEditor(
  page: Page,
  kind: "scheduled" | "event",
  id = `${kind}-1`,
) {
  const summary = automationReport.automations.find(
    (value) => value.id === id,
  )!;
  const common = {
    id: summary.id,
    revision: "a".repeat(64),
    title: summary.title,
    task: summary.task,
    credentialMode: "creator",
    outcomes: summary.outcomes,
    destination: {
      platform: "slack",
      channelId: summary.destination.channelId,
      teamId: summary.destination.teamId,
    },
    createdBy: { slackUserId: "U123" },
    ownedByViewer: summary.ownedByViewer,
  };
  const value = automationEditSchema.parse(
    kind === "scheduled"
      ? {
          ...common,
          kind,
          status: "active",
          nextRunAtMs: Date.parse("2026-08-10T16:00:00Z"),
          schedule: {
            kind: "recurring",
            description: "Every Monday at 9:00 AM",
            timezone: "America/Los_Angeles",
            recurrence: {
              frequency: "weekly",
              interval: 1,
              startDate: "2026-08-03",
              time: { hour: 9, minute: 0 },
              weekdays: [1],
            },
          },
        }
      : {
          ...common,
          kind,
          status: "active",
          trigger: {
            namespace: "github",
            resourceType: "issue",
            identifier: "getsentry/junior#42",
            label: "Issue 42",
            events: ["issue.closed"],
            match: {},
          },
        },
  );
  const state: { value: AutomationEdit; writes: unknown[] } = {
    value,
    writes: [],
  };
  const url = `**/api/automations/${summary.id}`;
  await page.route(`${url}/edit`, (route) =>
    route.fulfill({ json: state.value }),
  );
  if (value.kind === "scheduled") {
    await page.route(`${url}/preview`, (route) =>
      route.fulfill({
        json: {
          nextRunAtMs: Date.parse("2026-08-11T16:00:00Z"),
          schedule: value.schedule,
        },
      }),
    );
  }
  await page.route("**/api/automations/event-catalog", (route) =>
    route.fulfill({
      json: {
        namespaces: [
          {
            namespace: "github",
            displayName: "GitHub",
            events: {
              "issue.closed": { reach: { anyOf: ["state"] } },
              "issue.opened": { reach: "all" },
            },
            anyResourceFields: {
              state: {
                kind: "string",
                description: "Issue state",
                enum: ["open", "closed"],
                events: ["issue.closed", "issue.opened"],
              },
              closedBy: {
                kind: "string",
                description: "Login of who closed the issue",
                events: ["issue.closed"],
              },
            },
            resourceTypes: [
              {
                type: "issue",
                supportedEvents: ["issue.closed", "issue.opened"],
                matchFields: {
                  state: {
                    kind: "string",
                    description: "Issue state",
                    enum: ["open", "closed"],
                  },
                  closedBy: {
                    kind: "string",
                    description: "Login of who closed the issue",
                    events: ["issue.closed"],
                  },
                },
              },
            ],
          },
        ],
      },
    }),
  );
  await page.route(url, async (route) => {
    if (route.request().method() !== "PATCH") return route.fallback();
    const body = route.request().postDataJSON();
    state.writes.push(body);
    state.value = { ...state.value, ...body, revision: "b".repeat(64) };
    await route.fulfill({ json: state.value });
  });
  return state;
}
