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

type SentryIntegrations = Exclude<
  Sentry.NodeOptions["defaultIntegrations"],
  false | undefined
>;

const AI_INTEGRATIONS = new Set(["PiAi", "VercelAI"]);

export function aiIntegrations(): SentryIntegrations {
  const integrations = createSentryOptions({}).integrations;
  return typeof integrations === "function"
    ? integrations([]).filter(({ name }) => AI_INTEGRATIONS.has(name))
    : [];
}

export interface SentryCapture {
  client: () => Sentry.NodeClient;
  events: Sentry.ErrorEvent[];
  logs: SentryLog[];
  startedSpans: Parameters<typeof Sentry.spanToJSON>[0][];
  endedSpans: Parameters<typeof Sentry.spanToJSON>[0][];
  spans: ReturnType<typeof Sentry.spanToJSON>[];
  initClient: (options: Sentry.NodeOptions) => Sentry.NodeClient;
}

export function useSentryCapture(): SentryCapture {
  let client: Sentry.NodeClient | undefined;

  function init(overrides: Sentry.NodeOptions): Sentry.NodeClient {
    const created = Sentry.init({
      ...createSentryOptions({}),
      dsn: "https://public@example.com/1",
      tracesSampleRate: 1,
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
    initClient: init,
  };

  beforeAll(() => {
    client = init({});
  });

  afterAll(async () => {
    await client?.close();
  });

  beforeEach(() => {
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
