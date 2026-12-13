import {
  getClient,
  getCurrentScope,
  getGlobalScope,
  type BrowserOptions,
} from "@sentry/browser";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { gzipSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  initDashboardSentry,
  recordPageLoadFailed,
  sendFeedback,
} from "@dashboard/sentry";

type Span = Parameters<NonNullable<BrowserOptions["beforeSendSpan"]>>[0];

function span(attributes: Span["attributes"]): Span {
  return {
    attributes,
    is_segment: false,
    name: "Click",
    span_id: "span",
    start_timestamp: 1,
    status: "ok",
    trace_id: "trace",
  };
}

describe("dashboard browser Sentry", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    getCurrentScope().setClient(undefined);
    getGlobalScope().removeAttribute("app.dashboard.display_mode");
  });

  it("does not start without a server DSN", () => {
    vi.stubGlobal("window", {});

    initDashboardSentry();

    expect(getClient()).toBeUndefined();
  });

  it("removes search text and element labels from spans", () => {
    vi.stubGlobal("window", {
      __JUNIOR_DASHBOARD_SENTRY__: {
        dsn: "https://public@example.com/1",
        tracesSampleRate: 1,
      },
    });

    initDashboardSentry();

    const options = getClient()?.getOptions();
    expect(options?.dsn).toBe("https://public@example.com/1");
    expect(options?.integrations.map(({ name }) => name)).toEqual([
      "BrowserTracing",
      "FetchTracing",
      "LinkedTraces",
      "LongTasks",
    ]);
    const scrubbed = options?.beforeSendSpan?.(
      span({
        "browser.web_vital.inp.target":
          'div.h-[1px] > a.absolute[aria-label="Open Private plans"][title="Private plans"]',
        "browser.web_vital.cls.source.1":
          'li[title="Fix "a"] > b[c"] > p[title="secret"] > span.x',
        "browser.script.invoker":
          'IMG[src="https://host/x.png?token=abc"].onerror',
        "code.file.path": "http://localhost/conversations/c1?search=secret#top",
        "url.full": "http://localhost/api/threads?q=secret",
        "url.query": "q=secret",
      }),
    );

    expect(scrubbed?.attributes).toEqual({
      "browser.web_vital.inp.target": "div.h-[1px] > a.absolute",
      "browser.web_vital.cls.source.1": "li > span.x",
      "browser.script.invoker": "IMG.onerror",
      "code.file.path": "http://localhost/conversations/c1",
      "url.full": "http://localhost/api/threads",
    });
  });

  it("sends a Reply rating with the reader and comment", async () => {
    vi.stubGlobal("window", {
      __JUNIOR_DASHBOARD_SENTRY__: {
        dsn: "https://public@example.com/1",
        tracesSampleRate: 1,
      },
      location: {
        origin: "http://localhost",
        pathname: "/conversations/c1",
      },
    });
    initDashboardSentry();
    const items: unknown[] = [];
    getClient()?.on("beforeEnvelope", (envelope) => {
      items.push(...envelope[1].map(([, payload]) => payload));
    });

    sendFeedback({
      comment: "Wrong repo",
      threadId: "c1",
      kind: "reply_rating",
      messageId: "m1",
      rating: "bad",
      reader: { email: "ana@example.com", name: "Ana" },
    });

    await vi.waitFor(() => expect(items).toHaveLength(1));
    const event = items[0] as Record<string, unknown>;
    expect(event).toMatchObject({
      contexts: {
        feedback: {
          contact_email: "ana@example.com",
          message: "Bad reply: Wrong repo",
          name: "Ana",
          source: "dashboard_reply_rating",
          url: "http://localhost/conversations/c1",
        },
      },
      tags: {
        "app.reply.rating": "bad",
        "gen_ai.conversation.id": "c1",
        "messaging.message.id": "m1",
      },
      type: "feedback",
    });
    // The reader is only in the feedback context. The sent payload has no
    // breadcrumbs, request, or page content.
    expect(Object.keys(JSON.parse(JSON.stringify(event))).sort()).toEqual([
      "contexts",
      "environment",
      "event_id",
      "level",
      "platform",
      "sdk",
      "tags",
      "timestamp",
      "type",
    ]);
  });

  it("sends general feedback with its topic", async () => {
    vi.stubGlobal("window", {
      __JUNIOR_DASHBOARD_SENTRY__: {
        dsn: "https://public@example.com/1",
        tracesSampleRate: 1,
      },
      location: { origin: "http://localhost", pathname: "/" },
    });
    initDashboardSentry();
    const items: unknown[] = [];
    getClient()?.on("beforeEnvelope", (envelope) => {
      items.push(...envelope[1].map(([, payload]) => payload));
    });

    sendFeedback({
      comment: "The Inbox hides snoozed rows",
      kind: "general",
      reader: { email: "ana@example.com", name: "Ana" },
      topic: "new_ui",
    });

    await vi.waitFor(() => expect(items).toHaveLength(1));
    expect(items[0]).toMatchObject({
      contexts: {
        feedback: {
          contact_email: "ana@example.com",
          message: "The Inbox hides snoozed rows",
          name: "Ana",
          source: "dashboard_feedback",
        },
      },
      tags: { "app.feedback.topic": "new_ui" },
    });
  });

  it("records each compressed body size on its own fetch span", async () => {
    // Two requests to one URL overlap, and the first one finishes last.
    const bodies = [
      gzipSync(JSON.stringify({ rows: "x".repeat(10_000) })),
      gzipSync(JSON.stringify({ rows: "y" })),
    ];
    let requests = 0;
    const server = createServer((_request, response) => {
      const body = bodies[requests++];
      setTimeout(
        () => {
          response.writeHead(200, {
            "content-encoding": "gzip",
            "content-type": "application/json",
          });
          response.end(body);
        },
        body === bodies[0] ? 100 : 0,
      );
    });
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const { port } = server.address() as AddressInfo;
    vi.stubGlobal("window", {
      __JUNIOR_DASHBOARD_SENTRY__: {
        dsn: "https://public@example.com/1",
        tracesSampleRate: 1,
      },
    });
    const originalFetch = globalThis.fetch;
    try {
      initDashboardSentry();
      const client = getClient();
      const spans: Span[] = [];
      client?.on("beforeEnvelope", (envelope) => {
        for (const [, payload] of envelope[1]) {
          spans.push(...((payload as { items?: Span[] }).items ?? []));
        }
      });

      const url = `http://127.0.0.1:${port}/api/report`;
      const first = fetch(url).then((response) => response.text());
      await vi.waitFor(() => expect(requests).toBe(1));
      await Promise.all([
        first,
        fetch(url).then((response) => response.text()),
      ]);
      await vi.waitFor(async () => {
        await client?.flush();
        const fetchSpans = spans
          .filter(
            ({ attributes }) =>
              (attributes["sentry.op"] as { value?: string })?.value ===
              "http.client",
          )
          .sort((a, b) => a.start_timestamp - b.start_timestamp);
        expect(fetchSpans.map(({ attributes }) => attributes)).toMatchObject(
          bodies.map((body) => ({
            "http.response.body.size": { value: body.length },
          })),
        );
      });
    } finally {
      globalThis.fetch = originalFetch;
      server.close();
    }
  });

  it("reports an aborted fetch as cancelled, not failed", async () => {
    const server = createServer((request, response) => {
      if (request.url === "/api/failed") {
        response.writeHead(500);
        response.end();
        return;
      }
      // Answer late, after the page aborted the read.
      setTimeout(() => response.end("{}"), 50);
    });
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const { port } = server.address() as AddressInfo;
    vi.stubGlobal("window", {
      __JUNIOR_DASHBOARD_SENTRY__: {
        dsn: "https://public@example.com/1",
        tracesSampleRate: 1,
      },
    });
    const originalFetch = globalThis.fetch;
    try {
      initDashboardSentry();
      const client = getClient();
      const spans: Span[] = [];
      client?.on("beforeEnvelope", (envelope) => {
        for (const [, payload] of envelope[1]) {
          spans.push(...((payload as { items?: Span[] }).items ?? []));
        }
      });

      const abort = new AbortController();
      const aborted = fetch(`http://127.0.0.1:${port}/api/aborted`, {
        signal: abort.signal,
      });
      abort.abort();
      await expect(aborted).rejects.toThrow();
      // A request that fails on its own stays failed, even when the page
      // aborts its signal after it settled.
      const late = new AbortController();
      expect(
        (
          await fetch(`http://127.0.0.1:${port}/api/failed`, {
            signal: late.signal,
          })
        ).status,
      ).toBe(500);
      late.abort();
      server.close();
      const lateRefused = new AbortController();
      await expect(
        fetch(`http://127.0.0.1:${port}/api/refused`, {
          signal: lateRefused.signal,
        }),
      ).rejects.toThrow();
      lateRefused.abort();

      await vi.waitFor(async () => {
        await client?.flush();
        const statuses = Object.fromEntries(
          spans
            .filter(
              ({ attributes }) =>
                (attributes["sentry.op"] as { value?: string })?.value ===
                "http.client",
            )
            .map(({ attributes, status }) => [
              new URL((attributes["url.full"] as { value: string }).value)
                .pathname,
              status,
            ]),
        );
        expect(statuses).toEqual({
          "/api/aborted": "ok",
          "/api/failed": "error",
          "/api/refused": "error",
        });
      });
    } finally {
      globalThis.fetch = originalFetch;
      server.close();
    }
  });

  it("names the display mode on each span, and counts failed page loads", async () => {
    const spansIn = async (standalone: boolean) => {
      vi.stubGlobal("window", {
        __JUNIOR_DASHBOARD_SENTRY__: {
          dsn: "https://public@example.com/1",
          tracesSampleRate: 1,
        },
        matchMedia: (query: string) => ({
          matches: standalone && query === "(display-mode: standalone)",
        }),
      });
      initDashboardSentry();
      const client = getClient();
      const spans: Span[] = [];
      client?.on("beforeEnvelope", (envelope) => {
        for (const [, payload] of envelope[1]) {
          spans.push(...((payload as { items?: Span[] }).items ?? []));
        }
      });
      recordPageLoadFailed();
      await vi.waitFor(async () => {
        await client?.flush();
        expect(spans.map(({ name }) => name)).toEqual(["Page failed to load"]);
      });
      return spans;
    };

    const [installed] = await spansIn(true);
    expect(installed?.attributes["app.dashboard.display_mode"]).toEqual({
      type: "string",
      value: "standalone",
    });
    const [tab] = await spansIn(false);
    expect(tab?.attributes["app.dashboard.display_mode"]).toEqual({
      type: "string",
      value: "browser",
    });
  });
});
