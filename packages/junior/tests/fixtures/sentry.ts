import { afterAll, aroundEach, beforeAll, beforeEach } from "vitest";
import * as Sentry from "@/chat/sentry";
import {
  scrubPrivateSentryEvent,
  scrubPrivateSentryLog,
} from "@/chat/sentry-payload-filter";
import { createSentryOptions } from "@/instrumentation";

type SentryLog = Parameters<
  NonNullable<Sentry.NodeOptions["beforeSendLog"]>
>[0];

const AI_INTEGRATIONS = new Set(["PiAi", "VercelAI"]);

/**
 * The AI integrations from Junior's production Sentry options, with Junior's
 * span hooks and recording rules. Test and eval clients turn off the default
 * integrations, so they add these to record model calls as spans.
 */
export function aiIntegrations() {
  const integrations = createSentryOptions({}).integrations;
  return typeof integrations === "function"
    ? integrations([]).filter(({ name }) => AI_INTEGRATIONS.has(name))
    : [];
}

/** What the Sentry client sent during the current test, oldest first. */
export interface SentryCapture {
  client: () => Sentry.NodeClient;
  /** Error events after Junior's scrubbing. */
  events: Sentry.ErrorEvent[];
  /** Logs after Junior's scrubbing. */
  logs: SentryLog[];
  /** Spans as they start, so a test can read one that has not ended. */
  startedSpans: Parameters<typeof Sentry.spanToJSON>[0][];
  /** Spans as they end, before they have an end time. */
  endedSpans: Parameters<typeof Sentry.spanToJSON>[0][];
  /** Ended spans as JSON, with the scope attributes that the SDK sends. */
  spans: ReturnType<typeof Sentry.spanToJSON>[];
  /** Give the current test its own client with these options, such as a DSN. */
  initClient: (options: Sentry.NodeOptions) => Sentry.NodeClient;
}

/**
 * Run each test of the file with a real Sentry client that has Junior's
 * options and sends nothing. Each test starts with empty captures and its own
 * isolation scope, so tags and users do not leak into the next test.
 */
export function useSentryCapture(): SentryCapture {
  let client: Sentry.NodeClient | undefined;

  function init(overrides: Sentry.NodeOptions): Sentry.NodeClient {
    const created = Sentry.init({
      ...createSentryOptions({}),
      dsn: "https://public@example.com/1",
      tracesSampleRate: 1,
      // Default integrations patch Node and fetch for the whole worker. The
      // AI integrations only read the tracing channels that Sentry's
      // `--import` hook in `vitest.config.ts` injects.
      defaultIntegrations: false,
      integrations: aiIntegrations(),
      beforeSend: (event) => {
        capture.events.push(scrubPrivateSentryEvent(event));
        return null;
      },
      beforeSendLog: (log) => {
        const sent = scrubPrivateSentryLog(log);
        if (sent) capture.logs.push(sent);
        return null;
      },
      transport: () => ({
        send: async () => ({ statusCode: 200 }),
        flush: async () => true,
      }),
      ...overrides,
    });
    if (!created)
      throw new Error("useSentryCapture: Sentry.init made no client");
    created.on("spanStart", (span) => {
      capture.startedSpans.push(span);
    });
    created.on("spanEnd", (span) => {
      capture.endedSpans.push(span);
    });
    // A copy, because `beforeSendSpan` scrubs this object after the hook.
    created.on("processSpan", (span) => {
      capture.spans.push(structuredClone(span));
    });
    return created;
  }

  const capture: SentryCapture = {
    client: () => {
      if (!client) throw new Error("useSentryCapture: no client yet");
      return client;
    },
    events: [],
    logs: [],
    startedSpans: [],
    endedSpans: [],
    spans: [],
    // Each test has its own isolation scope, so the client stays in it.
    initClient: init,
  };

  beforeAll(() => {
    client = init({});
  });

  afterAll(async () => {
    await client?.close();
  });

  beforeEach(() => {
    // An earlier file in the worker can leave a scope bound to its client.
    if (client) Sentry.setCurrentClient(client);
    capture.events.length = 0;
    capture.logs.length = 0;
    capture.startedSpans.length = 0;
    capture.endedSpans.length = 0;
    capture.spans.length = 0;
  });

  aroundEach(async (runTest) => {
    await Sentry.withIsolationScope(() => runTest());
  });

  return capture;
}
