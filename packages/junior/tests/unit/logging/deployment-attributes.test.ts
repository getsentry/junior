import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { log } from "@/chat/logging";
import * as Sentry from "@/chat/sentry";
import { JUNIOR_VERSION } from "@/version";
import { configureTestLogging, useLogRecords } from "../../fixtures/logging";
import { useSentryCapture } from "../../fixtures/sentry";

const sentry = useSentryCapture();
const records = useLogRecords();
const ORIGINAL_NODE_ENV = process.env["NODE_ENV"];

afterEach(() => {
  process.env["NODE_ENV"] = ORIGINAL_NODE_ENV;
  vi.restoreAllMocks();
});

describe("deployment log attributes", () => {
  it("adds deployment metadata and the trace id only to console lines", () => {
    onTestFinished(() => configureTestLogging());
    configureTestLogging({
      SENTRY_RELEASE: " ",
      VERCEL_DEPLOYMENT_ID: "dpl_123",
      VERCEL_GIT_COMMIT_SHA: "git-sha",
    });
    process.env["NODE_ENV"] = "production";
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    const traceId = Sentry.startSpan({ name: "test", op: "test" }, (span) => {
      log.warn(
        "deployment.context.test",
        {
          "deployment.id": "caller-deployment",
          "service.version": "caller-version",
        },
        "Deployment context test",
      );
      return Sentry.spanToJSON(span).trace_id;
    });

    const line = String(warnSpy.mock.calls[0]?.[0] ?? "");
    expect(line).toContain(`trace_id=${traceId}`);
    expect(line).toContain("deployment.id=dpl_123");
    expect(line).toContain(`service.version=${JUNIOR_VERSION}+git-sha`);
    expect(line).toContain(`app.junior.version=${JUNIOR_VERSION}`);
    // `initSentry` puts deployment identity on the global scope for Sentry.
    for (const attributes of [
      records[0]?.attributes,
      sentry.logs[0]?.attributes,
    ]) {
      expect(attributes).not.toHaveProperty("app.junior.version");
      expect(attributes).not.toHaveProperty("trace_id");
    }
  });
});
