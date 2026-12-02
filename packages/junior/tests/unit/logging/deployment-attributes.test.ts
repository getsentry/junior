import { describe, expect, it, onTestFinished } from "vitest";
import { log } from "@/chat/logging";
import { JUNIOR_VERSION } from "@/version";
import { configureTestLogging, useLogRecords } from "../../fixtures/logging";

const records = useLogRecords();

describe("deployment log attributes", () => {
  it("adds deployment metadata to emitted log records", () => {
    onTestFinished(() => configureTestLogging());
    configureTestLogging({
      SENTRY_RELEASE: " ",
      VERCEL_DEPLOYMENT_ID: "dpl_123",
      VERCEL_GIT_COMMIT_SHA: "git-sha",
    });

    log.warn(
      "deployment.context.test",
      {
        "deployment.id": "caller-deployment",
        "service.version": "caller-version",
      },
      "Deployment context test",
    );

    expect(records).toHaveLength(1);
    expect(records[0]?.attributes).toMatchObject({
      "app.junior.version": JUNIOR_VERSION,
      "deployment.id": "dpl_123",
      "service.version": `${JUNIOR_VERSION}+git-sha`,
    });
  });
});
