// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { ObjectCard } from "../src/client/threads/ObjectCard";
import { ObjectRow } from "../src/client/threads/ObjectRow";
import { readMockObjectLinks } from "../src/mock-reporting/objects";
import { renderInDocument } from "./render-in-document";

const ISSUE = "https://acme.sentry.io/issues/JUNIOR-3ZK/";
const EVENT =
  "https://acme.sentry.io/projects/junior/events/7d3e9b1a5c2f4e8d9a0b6c1d2e3f4a5b/";
const CHART =
  "https://acme.sentry.io/explore/traces/?project=11&statsPeriod=24h";
const TRACE =
  "https://acme.sentry.io/explore/traces/trace/a8c0e1b2d3f4a5b6c7d8e9f0a1b2c3d4/";
const RELEASE = "https://acme.sentry.io/releases/junior%404.2.0/";
const DASHBOARD = "https://acme.sentry.io/dashboard/42/";
const MONITOR = "https://acme.sentry.io/monitors/4021/";
const ALERT = "https://acme.sentry.io/monitors/alerts/6363564/";
const PDF =
  "https://drive.google.com/file/d/1MockReleaseMetricsPdf_0123456789/view";
const DOC =
  "https://docs.google.com/document/d/1MockReleaseChecklist_0123456789/edit";
const CALENDAR_EVENT =
  "https://www.google.com/calendar/event?eid=cmVsNDJnb25vZ28ganVuaW9yQGV4YW1wbGUuY29t";
const MESSAGE = "https://acme.slack.com/archives/CQA456/p1770021700000100";
const VIDEO = "https://www.youtube.com/watch?v=MockLaunchDemo";

async function cardText(
  url: string,
  Card: typeof ObjectCard | typeof ObjectRow = ObjectCard,
) {
  const [link] = readMockObjectLinks([url]).objects;
  if (!link?.object) throw new Error(`No card for ${url}`);
  const container = await renderInDocument(<Card card={link.object} />);
  const texts = (selector: string) =>
    [...container.querySelectorAll(selector)].map(
      (element) => element.textContent?.replaceAll("\u202f", " ") ?? "",
    );
  const values = texts("dd");
  return [
    ...texts("p"),
    ...[...container.querySelectorAll("img")].map((image) => image.src),
    ...texts("figcaption").map((caption) => `[chart] ${caption}`),
    ...texts("li").map((item) => `- ${item}`),
    ...texts("dt").map((label, index) => `${label}: ${values[index]}`),
  ].join("\n");
}

describe("object card", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("shows the facts of a Sentry issue, event, release, monitor, and alert", async () => {
    vi.stubEnv("TZ", "UTC");
    expect(await cardText(ISSUE)).toMatchInlineSnapshot(`
      "Sentry issue · sentry · JUNIOR-3ZK
      app/checkout.ts in submitOrder
      1,234 events, 56 users
      [chart] Events, last 24 hours
      State: unresolved
      Assignees: Morgan Lee
      Priority: High
      Project: junior
      Labels: error, regressed"
    `);
    expect(await cardText(EVENT)).toMatchInlineSnapshot(`
      "Sentry event · sentry · 7d3e9b1a · Feb 2, 2026, 8:40 AM
      app/checkout.ts in submitOrder
      Level: error
      Project: junior
      Release: junior@4.2.0
      Environment: production"
    `);
    expect(await cardText(RELEASE)).toMatchInlineSnapshot(`
      "Sentry release · sentry · 4.2.0 · Feb 2, 2026, 8:25 AM
      Projects: junior, junior-dashboard
      New issues: 3
      Crash-free sessions: 99.42%
      Deploys: 2, last to production"
    `);
    expect(await cardText(MONITOR)).toMatchInlineSnapshot(`
      "Sentry monitor · sentry
      Pages the checkout team when p95 checkout spans pass 800 ms.
      [chart] p95(span.duration), last 4 h
      State: Alerting
      Kind: Metric alert
      Project: junior
      Environment: production
      Alerts on: p95(span.duration) per 5 min"
    `);
    expect(await cardText(ALERT)).toMatchInlineSnapshot(`
      "Sentry alert · sentry
      State: Enabled
      Project: junior
      When: First seen · Feedback · app.feedback.topic is new_checkout
      Notifies: Email member, Slack #checkout-feedback
      Last triggered: Feb 2, 2026, 8:38 AM"
    `);
  });

  it("draws the charts, spans, and widgets of a Sentry query, trace, and dashboard in a message", async () => {
    expect(await cardText(CHART, ObjectRow)).toMatchInlineSnapshot(`
      "Explore traces · sentry
      [chart] Last 24 hours
      - http.client
      - db
      - cache.get"
    `);
    expect(await cardText(TRACE, ObjectRow)).toMatchInlineSnapshot(`
      "Sentry trace · sentry · a8c0e1b2
      [chart] Top-level spans
      - http.server POST /api/checkout2.43 s
      - middleware authenticate38 ms
      - db SELECT * FROM carts WHERE id = %s120 ms
      - cache.get cart:totals6 ms
      - db SELECT * FROM cart_items WHERE cart_id = %s410 ms
      - http.client POST https://payments.internal/charge1.48 s
      - queue.publish orders.created55 ms
      - serialize CheckoutResponse260 ms
      Duration: 2.43 s
      Spans: 186
      Issues: 2 errors, 1 performance issue
      Projects: storefront, checkout-api, payments"
    `);
    expect(await cardText(DASHBOARD, ObjectRow)).toMatchInlineSnapshot(`
      "Sentry dashboard · sentry
      [chart] Checkout p95
      [chart] Log volume by severity
      [chart] Token usage
      - error
      - warning
      - Checkout p95Line chart
      - Log volume by severityBar chart
      - Token usageArea chart
      - Errors by releaseLine chart
      - Slowest endpointsTable
      - Crash-free sessionsBig number
      - Cart sizeLine chart
      - Payment retriesBar chart
      Widgets: 9
      Projects: junior, junior-dashboard
      Environments: production
      Time range: Last 24 hours"
    `);
  });

  it("shows the facts of a document, calendar event, message, and video", async () => {
    vi.stubEnv("TZ", "UTC");
    expect(await cardText(PDF)).toMatchInlineSnapshot(`
      "PDF · google
      http://localhost:3000/api/images/mock-release-metrics.thumbnail?w=640&v=1770018000000
      Owner: Morgan Lee
      Modified: Feb 2, 2026, 7:40 AM"
    `);
    expect(await cardText(DOC)).toMatchInlineSnapshot(`
      "Google Doc · google
      Run these steps in order before the 4.2 release. Each owner checks their step, and the release lead signs off in the go/no-go meeting.
      Owner: Morgan Lee
      Modified: Feb 2, 2026, 8:15 AM"
    `);
    expect(await cardText(CALENDAR_EVENT)).toMatchInlineSnapshot(`
      "Calendar event · google
      Decide go or no-go for 4.2. Bring the open risk list and the checklist status.
      When: Mon, Feb 2, 15:00 – 15:30 PST"
    `);
    expect(await cardText(MESSAGE)).toMatchInlineSnapshot(`
      "Message · #proj-release
      Release notes are ready for review. Ping me before the train leaves at 3 PM, and I will hold the payments deploy until the pin lands.
      Channel: #proj-release
      Author: Morgan Lee
      Sent: Feb 2, 2026, 8:41 AM"
    `);
    expect(await cardText(VIDEO)).toMatchInlineSnapshot(`
      "YouTube · Sentry
      http://localhost:3000/api/images/mock-thumbnail.signature?w=640"
    `);
  });
});
