import { afterEach, expect, it, vi } from "vitest";

const { runSnapshotCreate } = vi.hoisted(() => ({
  runSnapshotCreate: vi.fn<
    typeof import("@/cli/snapshot-create").runSnapshotCreate
  >(async () => {}),
}));
vi.mock("@/cli/snapshot-create", () => ({ runSnapshotCreate }));

import { installTestAppContext } from "@junior-tests/fixtures/app-context";
import { create as createProfile } from "@/chat/sandbox/snapshot/profile";
import {
  defineJuniorPlugins,
  pluginCatalogConfigFromPluginSet,
} from "@/plugins";
import { evalRuntimePlugins } from "../../src/eval-plugin-fixtures";
import { warmSandboxSnapshot } from "../../src/snapshot-warmup";

afterEach(() => {
  runSnapshotCreate.mockReset();
});

it("warms the same Sentry dependency profile the scenario uses and leaves the eval app as it was", async () => {
  const packages = ["@sentry/junior-sentry"];
  const scenarioApp = installTestAppContext({
    pluginConfig: pluginCatalogConfigFromPluginSet(
      defineJuniorPlugins([...packages, ...evalRuntimePlugins(packages)]),
    ),
  });
  const scenarioProfile = createProfile(scenarioApp, "node22");
  expect(scenarioProfile?.dependencies).toContainEqual({
    type: "npm",
    package: "sentry",
    version: "latest",
  });
  const evalApp = installTestAppContext({ pluginConfig: { packages: [] } });
  const originalProfile = createProfile(evalApp, "node22");

  await warmSandboxSnapshot(evalApp, packages);

  expect(runSnapshotCreate).toHaveBeenCalledOnce();
  const pluginSet = runSnapshotCreate.mock.calls[0]?.[1]?.pluginSet;
  if (!pluginSet) throw new Error("warmup passed no plugin set");
  const warmedApp = installTestAppContext({
    pluginConfig: pluginCatalogConfigFromPluginSet(pluginSet),
  });
  expect(createProfile(warmedApp, "node22")).toEqual(scenarioProfile);
  expect(
    warmedApp.catalog.getDefinition("sentry")?.manifest.credentials,
  ).toMatchObject({ type: "oauth-bearer" });
  expect(createProfile(evalApp, "node22")).toEqual(originalProfile);
});
