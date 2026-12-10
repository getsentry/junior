import { httpHeadersToSpanAttributes } from "@sentry/node";
import { describe, expect, it } from "vitest";
import { JUNIOR_VERSION } from "@/version";
import { runWithConversationPrivacy } from "@/chat/conversation-privacy";
import { createSentryOptions } from "@/instrumentation";

describe("createSentryOptions", () => {
  it("keeps private data out of what Sentry collects", () => {
    const options = createSentryOptions({
      SENTRY_DSN: "https://public@example.com/1",
      SENTRY_RELEASE: " ",
      VERCEL_GIT_COMMIT_SHA: "git-sha",
    });
    expect(options?.release).toBe(`${JUNIOR_VERSION}+git-sha`);
    const dataCollection = options?.dataCollection;
    expect(dataCollection).toMatchObject({
      httpBodies: [],
      databaseQueryData: false,
      urlQueryParams: false,
    });
    const headerAttributes = httpHeadersToSpanAttributes(
      {
        forwarded: "for=1.2.3.4;sig=secret",
        "user-agent": "git/2.47",
        "vercel-forwarded-path": "/api/search?query=secret",
        "x-github-event": "push",
        "x-hub-signature-256": "sha256=secret",
        "x-slack-signature": "v0=secret",
      },
      // The SDK applies resolved options; header filtering reads only these.
      {
        cookies: true,
        httpHeaders: { response: true, ...(dataCollection?.httpHeaders as {}) },
      } as never,
    );
    expect(JSON.stringify(headerAttributes)).not.toContain("secret");
    expect(headerAttributes).toMatchObject({
      "http.request.header.user-agent": ["git/2.47"],
      "http.request.header.x-github-event": ["push"],
    });
    expect(options?.beforeSend).toEqual(expect.any(Function));
    expect(options?.beforeSendLog).toEqual(expect.any(Function));
    expect(options?.beforeSendSpan).toEqual(expect.any(Function));
    const http = { name: "Http", setupOnce: () => {} };
    const integrations = options.integrations;
    expect(typeof integrations).toBe("function");
    expect(
      (typeof integrations === "function"
        ? integrations([
            http,
            { name: "Anthropic_AI", setupOnce: () => {} },
            { name: "PiAi", setupOnce: () => {} },
            { name: "VercelAI", setupOnce: () => {} },
            { name: "Dedupe", setupOnce: () => {} },
            { name: "NodeFetch", setupOnce: () => {} },
            { name: "Redis", setupOnce: () => {} },
          ])
        : []
      ).map((integration) => integration.name),
    ).toEqual(["Http", "Redis", "NodeFetch", "PiAi", "VercelAI"]);
    const span: {
      attributes: Record<string, unknown>;
      end_timestamp: number;
      is_segment: boolean;
      name: string;
      span_id: string;
      start_timestamp: number;
      status: "ok";
      trace_id: string;
    } = {
      attributes: {
        "gen_ai.input.messages": "private input",
      },
      end_timestamp: 2,
      is_segment: false,
      name: "gen_ai.chat",
      span_id: "span",
      start_timestamp: 1,
      status: "ok",
      trace_id: "trace",
    };
    runWithConversationPrivacy("private", () =>
      options?.beforeSendSpan?.(span),
    );
    expect(span.attributes["gen_ai.input.messages"]).toBeUndefined();
    expect(span.attributes["app.conversation.payload_redacted"]).toBe(true);
  });
});
