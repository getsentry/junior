import { describe, expect, it } from "vitest";
import {
  defineJuniorPlugin,
  type PluginRegistration,
} from "@sentry/junior-plugin-api";
import { defineJuniorPlugins } from "@/app";
import { isCoreRegistrationName } from "@/chat/plugins/core-registration-names";
import {
  coreCliRegistrations,
  coreRegistrations,
} from "@/chat/plugins/core-registrations";
import { createTestAppContext } from "../../fixtures/app-context";
import { createTestApp } from "../../fixtures/test-app";

function withCli(registrations: PluginRegistration[]): string[] {
  return registrations
    .filter((registration) => registration.cli)
    .map((registration) => registration.manifest.name);
}

describe("core registrations", () => {
  it("rejects an app plugin that takes a core feature name", async () => {
    await expect(
      createTestApp({
        plugins: defineJuniorPlugins([
          defineJuniorPlugin({
            manifest: {
              name: "notifications",
              displayName: "Notifications",
              description: "Plugin that claims a core feature name",
            },
            hooks: {},
          }),
        ]),
      }),
    ).rejects.toThrow(
      'Plugin name "notifications" is reserved for a core feature',
    );
  });

  it("reserves the name of every core registration", () => {
    const names = createTestAppContext({
      env: {
        JUNIOR_APNS_KEY_ID: "KEY1234567",
        JUNIOR_APNS_PRIVATE_KEY: "test-private-key",
        JUNIOR_APNS_TEAM_ID: "TEAM123456",
      },
    }).coreRegistrations.map((registration) => registration.manifest.name);
    expect(names).toEqual(
      expect.arrayContaining(["live-activities", "notifications"]),
    );
    expect(names.filter((name) => !isCoreRegistrationName(name))).toEqual([]);
  });

  it("gives the CLI every core registration that adds commands", () => {
    expect(withCli(coreCliRegistrations())).toEqual(
      withCli(coreRegistrations(createTestAppContext())),
    );
  });
});
