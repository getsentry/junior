import { defineJuniorPlugin } from "@sentry/junior-plugin-api";
import { describe, expect, it } from "vitest";

describe("defineJuniorPlugin", () => {
  it("rejects top-level plugin registration names", () => {
    expect(() =>
      defineJuniorPlugin({
        name: "legacy",
        manifest: {
          name: "legacy",
          displayName: "Legacy",
          description: "Legacy plugin",
        },
      } as Parameters<typeof defineJuniorPlugin>[0] & { name: string }),
    ).toThrow("defineJuniorPlugin() uses manifest.name for identity.");
  });

  it("rejects invalid plugin event registrations", () => {
    expect(() =>
      defineJuniorPlugin({
        manifest: {
          name: "event-demo",
          displayName: "Event Demo",
          description: "Invalid event registration",
        },
        events: {
          resourceTypes: [{ type: "issue", supportedEvents: ["closed"] }],
          events: { closed: { reach: "resource" } },
        },
      }),
    ).toThrow('Plugin "event-demo" events is invalid.');

    expect(() =>
      defineJuniorPlugin({
        manifest: {
          name: "event-demo",
          displayName: "Event Demo",
          description: "Duplicate event registration",
        },
        events: {
          resourceTypes: [
            {
              type: "issue",
              supportedEvents: ["issue.closed", "issue.closed"],
            },
          ],
          events: { "issue.closed": { reach: "resource" } },
        },
      }),
    ).toThrow('Plugin "event-demo" events is invalid.');

    expect(() =>
      defineJuniorPlugin({
        manifest: {
          name: "event-demo",
          displayName: "Event Demo",
          description: "Invalid identifier pattern",
        },
        events: {
          resourceTypes: [
            {
              type: "issue",
              identifier: { format: "owner/repo#number", pattern: "(" },
              supportedEvents: ["issue.closed"],
            },
          ],
          events: { "issue.closed": { reach: "resource" } },
        },
      }),
    ).toThrow('Plugin "event-demo" events is invalid.');
  });
});
