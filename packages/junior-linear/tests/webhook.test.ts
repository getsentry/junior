import { createHmac } from "node:crypto";
import {
  eventMatches,
  type EventInput,
  type EventMatch,
} from "@sentry/junior-plugin-api";
import {
  filterEventMismatches,
  identifierMatchMismatches,
} from "@sentry/junior-testing/event-filters";
import { afterEach, describe, expect, it, vi } from "vitest";
import { linearPlugin } from "../src";
import { createLinearWebhookRoute } from "../src/webhooks/handler";
import { normalizeLinearEvents } from "../src/webhooks/events";

const SECRET = "linear-webhook-secret";

function issueBody(action = "create") {
  return {
    action,
    actor: { id: "user-1", name: "Linear Orbit", type: "user" },
    createdAt: "2026-08-14T15:00:00.000Z",
    data: {
      assignee: { id: "user-2", name: "Bojan Oro" },
      description: "Disk xyz is approaching 80% capacity.",
      id: "2174add1-f7c8-44e3-bbf3-2d60b5ea8bc9",
      identifier: "SRE-123",
      labels: [{ id: "label-1", name: "datadog" }],
      priorityLabel: "High",
      project: { id: "project-1", name: "SRE monitors" },
      state: { id: "state-1", name: "Triage" },
      team: { id: "team-1", key: "SRE", name: "Site Reliability" },
      title: "Disk xyz is approaching capacity",
      url: "https://linear.app/getsentry/issue/SRE-123/disk-xyz",
    },
    type: "Issue",
    url: "https://linear.app/getsentry/issue/SRE-123/disk-xyz",
    webhookTimestamp: 1_786_719_600_000,
  };
}

function signedRawRequest(
  rawBody: string,
  options: {
    delivery?: string;
    event?: string;
    secret?: string;
  } = {},
): Request {
  const signature = createHmac("sha256", options.secret ?? SECRET)
    .update(rawBody)
    .digest("hex");
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "linear-event": options.event ?? "Issue",
    "linear-signature": signature,
  };
  if (options.delivery !== "") {
    headers["linear-delivery"] = options.delivery ?? "delivery-1";
  }
  return new Request("https://example.test/api/webhooks/linear", {
    body: rawBody,
    headers,
    method: "POST",
  });
}

function signedRequest(
  body: unknown,
  options?: Parameters<typeof signedRawRequest>[1],
): Request {
  return signedRawRequest(JSON.stringify(body), options);
}

function routeFixture() {
  const events: EventInput[] = [];
  return {
    events,
    route: createLinearWebhookRoute({
      events: {
        async publish(event) {
          events.push(event);
          return { startedWork: false };
        },
      },
      webhookSecret: () => SECRET,
    }),
  };
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("Linear webhook events", () => {
  it("declares filter events that match the data the webhooks set", () => {
    expect(
      filterEventMismatches({
        resourceTypes: linearPlugin().events?.resourceTypes ?? [],
        events: normalizeLinearEvents({
          body: issueBody(),
          linearEvent: "Issue",
        }),
      }),
    ).toEqual([]);
  });

  it("turns each identifier into filters that select only its events", () => {
    const events = [
      ["sre-123", "sre"],
      ["SRE-124", "SRE"],
      ["OPS-123", "OPS"],
    ].flatMap(([identifier, teamKey]) => {
      const body = issueBody();
      body.data.id = `issue-${identifier}`;
      body.data.identifier = identifier!;
      body.data.team.key = teamKey!;
      return normalizeLinearEvents({ body, linearEvent: "Issue" });
    });
    const toMatch = (event: { identifier: string }): EventMatch => {
      const identifier = event.identifier.toUpperCase();
      return /-\d+$/.test(identifier)
        ? { issueIdentifier: identifier }
        : { teamKey: identifier };
    };

    expect(
      identifierMatchMismatches({
        resourceTypes: linearPlugin().events?.resourceTypes ?? [],
        events,
        matches: eventMatches,
        toMatch,
      }),
    ).toEqual([]);
  });

  it("publishes an assignment when an issue gets a new assignee", () => {
    const assigned = (previous: Record<string, unknown>, createdAt?: string) =>
      normalizeLinearEvents({
        body: {
          ...issueBody("update"),
          ...(createdAt ? { createdAt } : undefined),
          updatedFrom: previous,
        },
        linearEvent: "Issue",
      });

    const events = assigned({ assigneeId: null });
    expect(events).toEqual([
      expect.objectContaining({
        data: {
          assigneeId: "user-2",
          issueIdentifier: "SRE-123",
          teamKey: "SRE",
          url: "https://linear.app/getsentry/issue/SRE-123/disk-xyz",
        },
        eventType: "issue.assigned",
        identifier: "SRE-123",
        trustedSummary: "Linear issue SRE-123 was assigned.",
      }),
      expect.objectContaining({
        eventType: "issue.assigned",
        identifier: "SRE",
      }),
    ]);
    expect(assigned({ assigneeId: "user-3" })[0]?.eventKey).toBe(
      events[0]?.eventKey,
    );
    expect(
      assigned({ assigneeId: null }, "2026-08-15T15:00:00.000Z")[0]?.eventKey,
    ).not.toBe(events[0]?.eventKey);
  });

  it("ignores updates that do not add an assignee", () => {
    const body = { ...issueBody("update"), updatedFrom: { title: "Old" } };
    const unassigned = {
      ...body,
      data: { ...body.data, assignee: null },
      updatedFrom: { assigneeId: "user-2" },
    };

    expect(normalizeLinearEvents({ body, linearEvent: "Issue" })).toEqual([]);
    expect(
      normalizeLinearEvents({ body: unassigned, linearEvent: "Issue" }),
    ).toEqual([]);
  });

  it("normalizes a created issue for the issue and team", () => {
    expect(
      normalizeLinearEvents({
        body: issueBody(),
        linearEvent: "Issue",
      }),
    ).toEqual([
      {
        data: {
          issueIdentifier: "SRE-123",
          teamKey: "SRE",
          url: "https://linear.app/getsentry/issue/SRE-123/disk-xyz",
        },
        eventKey: "linear:2174add1-f7c8-44e3-bbf3-2d60b5ea8bc9:issue.created",
        eventType: "issue.created",
        identifier: "SRE-123",
        occurredAtMs: Date.parse("2026-08-14T15:00:00.000Z"),
        trustedSummary: "Linear issue SRE-123 was created.",
        untrustedText: [
          "Title: Disk xyz is approaching capacity",
          "Description: Disk xyz is approaching 80% capacity.",
          "State: Triage",
          "Priority: High",
          "Project: SRE monitors",
          "Labels: datadog",
          "Assignee: Bojan Oro",
          "URL: https://linear.app/getsentry/issue/SRE-123/disk-xyz",
        ].join("\n"),
      },
      expect.objectContaining({
        identifier: "SRE",
        trustedSummary: "Linear issue SRE-123 was created.",
      }),
      expect.objectContaining({
        eventType: "issue.assigned",
        identifier: "SRE-123",
      }),
      expect.objectContaining({
        eventType: "issue.assigned",
        identifier: "SRE",
      }),
    ]);
  });

  it("publishes the events from a valid signed delivery", async () => {
    const fixture = routeFixture();

    const response = await fixture.route.handler(signedRequest(issueBody()));

    expect(response.status).toBe(200);
    await expect(response.text()).resolves.toBe("Accepted");
    expect(fixture.events.map((event) => event.identifier)).toEqual([
      "SRE-123",
      "SRE",
      "SRE-123",
      "SRE",
    ]);
  });

  it("uses a stable event key across webhook delivery retries", async () => {
    const fixture = routeFixture();

    await fixture.route.handler(
      signedRequest(issueBody(), { delivery: "delivery-1" }),
    );
    await fixture.route.handler(
      signedRequest(issueBody(), { delivery: "delivery-2" }),
    );

    expect(new Set(fixture.events.map((event) => event.eventKey))).toEqual(
      new Set([
        "linear:2174add1-f7c8-44e3-bbf3-2d60b5ea8bc9:issue.created",
        `linear:2174add1-f7c8-44e3-bbf3-2d60b5ea8bc9:issue.assigned:user-2:${Date.parse("2026-08-14T15:00:00.000Z")}`,
      ]),
    );
  });

  it("uses the trimmed environment secret for plugin ingress", async () => {
    vi.stubEnv("LINEAR_WEBHOOK_SECRET", ` ${SECRET} `);
    const publish = vi.fn(async () => {});
    const [route] =
      linearPlugin().hooks?.routes?.({
        events: { publish },
      } as never) ?? [];

    const response = await route?.handler(signedRequest(issueBody()));

    expect(response?.status).toBe(200);
    expect(publish).toHaveBeenCalledTimes(4);
    expect(linearPlugin().events?.isEnabled?.()).toBe(true);
  });

  it("rejects a delivery whose signature does not match", async () => {
    const fixture = routeFixture();

    const response = await fixture.route.handler(
      signedRequest(issueBody(), { secret: "wrong-secret" }),
    );

    expect(response.status).toBe(401);
    expect(fixture.events).toEqual([]);
  });

  it("accepts but ignores unsupported resources and actions", async () => {
    const fixture = routeFixture();

    const unsupportedResource = await fixture.route.handler(
      signedRequest(issueBody(), { event: "Comment" }),
    );
    const unsupportedAction = await fixture.route.handler(
      signedRequest(issueBody("update")),
    );

    expect(unsupportedResource.status).toBe(200);
    expect(unsupportedAction.status).toBe(200);
    expect(fixture.events).toEqual([]);
  });

  it("rejects malformed signed input", async () => {
    const fixture = routeFixture();

    const missingDelivery = await fixture.route.handler(
      signedRequest(issueBody(), { delivery: "" }),
    );
    const malformedJson = await fixture.route.handler(
      signedRawRequest("not-json"),
    );

    expect(missingDelivery.status).toBe(400);
    expect(malformedJson.status).toBe(400);
    expect(fixture.events).toEqual([]);
  });

  it("propagates publisher failures so Linear can retry", async () => {
    const route = createLinearWebhookRoute({
      events: {
        async publish() {
          throw new Error("queue unavailable");
        },
      },
      webhookSecret: () => SECRET,
    });

    await expect(route.handler(signedRequest(issueBody()))).rejects.toThrow(
      "queue unavailable",
    );
  });
});
