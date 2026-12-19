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
    const names = createTestAppContext().coreRegistrations.map(
      (registration) => registration.manifest.name,
    );
    expect(names.filter((name) => !isCoreRegistrationName(name))).toEqual([]);
  });

  it("gives the CLI every core registration that adds commands", () => {
    expect(withCli(coreCliRegistrations())).toEqual(
      withCli(coreRegistrations(createTestAppContext())),
    );
  });
});
