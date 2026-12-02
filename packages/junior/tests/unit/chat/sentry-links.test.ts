import { describe, expect, it } from "vitest";
import {
  buildSentryEventUrl,
  formatSentryEventReference,
} from "@/chat/sentry-links";
import { useConfig } from "../../fixtures/config";
import { useAppContext } from "../../fixtures/app-context";
import { useSentryCapture } from "../../fixtures/sentry";

const testApp = useAppContext();
const sentry = useSentryCapture();

describe("sentry links", () => {
  it("builds SaaS event urls with org subdomain and project", () => {
    const configured = useConfig(testApp(), {}, { SENTRY_ORG_SLUG: "my-org" });
    sentry.initClient({ dsn: "https://public@o123.ingest.us.sentry.io/4501" });

    expect(
      buildSentryEventUrl(configured, "0123456789abcdef0123456789abcdef"),
    ).toBe(
      "https://my-org.sentry.io/issues/?project=4501&query=0123456789abcdef0123456789abcdef",
    );
  });

  it("builds self-hosted event urls under /organizations/{slug}", () => {
    const configured = useConfig(testApp(), {}, { SENTRY_ORG_SLUG: "my-org" });
    sentry.initClient({ dsn: "https://public@sentry.example.com/4501" });

    expect(
      buildSentryEventUrl(configured, "0123456789abcdef0123456789abcdef"),
    ).toBe(
      "https://sentry.example.com/organizations/my-org/issues/?project=4501&query=0123456789abcdef0123456789abcdef",
    );
  });

  it("omits event urls when Sentry config is incomplete", () => {
    const configured = useConfig(testApp(), {}, { SENTRY_ORG_SLUG: undefined });
    sentry.initClient({ dsn: "https://public@o123.ingest.sentry.io/4501" });

    expect(
      buildSentryEventUrl(configured, "0123456789abcdef0123456789abcdef"),
    ).toBeUndefined();
    expect(
      formatSentryEventReference(
        configured,
        "0123456789abcdef0123456789abcdef",
      ),
    ).toBe("`event_id=0123456789abcdef0123456789abcdef`");
  });

  it("links failure references to the Sentry event", () => {
    const configured = useConfig(testApp(), {}, { SENTRY_ORG_SLUG: "my-org" });
    sentry.initClient({ dsn: "https://public@o123.ingest.us.sentry.io/4501" });

    expect(
      formatSentryEventReference(
        configured,
        "0123456789abcdef0123456789abcdef",
      ),
    ).toBe(
      "[event_id=0123456789abcdef0123456789abcdef](https://my-org.sentry.io/issues/?project=4501&query=0123456789abcdef0123456789abcdef)",
    );
  });
});
