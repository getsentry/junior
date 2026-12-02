import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createPluginCatalogRuntime } from "@/chat/plugins/registry";
import { createTestAppContext } from "../../fixtures/app-context";

// An app directory with its own package.json, so package discovery reads
// only the node_modules that the test writes.
async function createAppRoot(prefix: string): Promise<string> {
  const appRoot = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), prefix)),
  );
  await fs.writeFile(
    path.join(appRoot, "package.json"),
    JSON.stringify({ name: "temp-junior-app", private: true }),
    "utf8",
  );
  return appRoot;
}

function packageDir(appRoot: string, packageName: string): string {
  return path.join(appRoot, "node_modules", ...packageName.split("/"));
}

function catalogFor(appRoot: string, pluginRoots: string[] = []) {
  return createPluginCatalogRuntime({ cwd: appRoot, pluginRoots });
}

const CODE_PLUGIN_MANIFEST = {
  name: "code-plugin",
  displayName: "Code Plugin",
  description: "Code plugin",
  configKeys: [],
};

describe("plugin registry", () => {
  it("is empty when no local or installed plugin packages are present", async () => {
    const appRoot = await createAppRoot("junior-plugin-empty-");
    const app = createTestAppContext({
      paths: { cwd: appRoot, pluginRoots: [] },
    });
    const registry = app.catalog;

    expect(registry.getProviders()).toEqual([]);
    expect(registry.getSkillRoots()).toEqual([]);
    expect(registry.getOAuthConfig("unknown")).toBeUndefined();
    expect(registry.isProvider("sentry")).toBe(false);
    expect(registry.isConfigKey("sentry.org")).toBe(false);
    expect(() =>
      registry.createBroker(app, "sentry", {
        userTokenStore: {
          get: async () => undefined,
          set: async () => {},
          delete: async () => {},
          withRefresh: async (_userId, _provider, callback) => callback(),
        },
      }),
    ).toThrow('Unknown plugin provider: "sentry"');
  });

  it("reloads plugin state after packaged content changes", async () => {
    const appRoot = await createAppRoot("junior-plugin-reload-");
    const pluginRoot = packageDir(appRoot, "@acme/demo-plugin");
    const skillsRoot = path.join(pluginRoot, "skills");
    await fs.mkdir(skillsRoot, { recursive: true });

    const registry = catalogFor(appRoot);
    registry.setConfig({ packages: ["@acme/demo-plugin"] });
    expect(registry.getProviders()).toEqual([]);

    await fs.writeFile(
      path.join(pluginRoot, "plugin.yaml"),
      ["name: demo", "display-name: Demo", "description: Demo plugin"].join(
        "\n",
      ),
      "utf8",
    );

    expect(registry.getProviders()).toHaveLength(1);
    expect(registry.getProviders()[0]?.manifest.name).toBe("demo");
    expect(registry.getSkillRoots()).toContain(skillsRoot);
    expect(registry.isProvider("demo")).toBe(true);
  });

  it("creates isolated catalog runtimes", async () => {
    const appRoot = await createAppRoot("junior-plugin-isolated-");
    const first = catalogFor(appRoot);
    const second = catalogFor(appRoot);

    first.setConfig({
      inlineManifests: [
        {
          manifest: {
            name: "first",
            displayName: "First",
            description: "First plugin",
            configKeys: [],
          },
        },
      ],
    });
    second.setConfig({
      inlineManifests: [
        {
          manifest: {
            name: "second",
            displayName: "Second",
            description: "Second plugin",
            configKeys: [],
          },
        },
      ],
    });

    expect(first.getProviders().map((plugin) => plugin.manifest.name)).toEqual([
      "first",
    ]);
    expect(second.getProviders().map((plugin) => plugin.manifest.name)).toEqual(
      ["second"],
    );
    expect(catalogFor(appRoot).getProviders()).toEqual([]);
  });

  it("does not register migrations from plugin yaml packages", async () => {
    const appRoot = await createAppRoot("junior-plugin-yaml-migrations-");
    const pluginRoot = packageDir(appRoot, "@acme/demo-plugin");
    const migrationsRoot = path.join(pluginRoot, "migrations");
    await fs.mkdir(migrationsRoot, { recursive: true });
    await fs.writeFile(
      path.join(pluginRoot, "plugin.yaml"),
      ["name: demo", "display-name: Demo", "description: Demo plugin"].join(
        "\n",
      ),
      "utf8",
    );
    await fs.writeFile(
      path.join(migrationsRoot, "0001_init.sql"),
      "CREATE TABLE junior_demo_records (id text PRIMARY KEY);",
      "utf8",
    );

    const registry = catalogFor(appRoot);
    registry.setConfig({ packages: ["@acme/demo-plugin"] });

    expect(registry.getProviders()).toHaveLength(1);
    expect(registry.getProviders()[0]?.manifest.name).toBe("demo");
    expect(registry.getMigrationRoots()).toEqual([]);
  });

  it("ignores package migrations without inline code registrations", async () => {
    const appRoot = await createAppRoot("junior-plugin-unowned-migrations-");
    const pluginRoot = packageDir(appRoot, "@acme/code-plugin");
    await fs.mkdir(path.join(pluginRoot, "migrations"), { recursive: true });

    const registry = catalogFor(appRoot);
    registry.setConfig({
      packages: ["@acme/code-plugin"],
    });

    expect(registry.getMigrationRoots()).toEqual([]);
  });

  it("registers named migrations from inline code plugin packages", async () => {
    const appRoot = await createAppRoot("junior-plugin-code-migrations-");
    const pluginRoot = packageDir(appRoot, "@acme/code-plugin");
    const migrationsRoot = path.join(pluginRoot, "migrations");
    await fs.mkdir(migrationsRoot, { recursive: true });
    await fs.writeFile(
      path.join(migrationsRoot, "0001_init.sql"),
      "CREATE TABLE junior_code_plugin_records (id text PRIMARY KEY);",
      "utf8",
    );

    const registry = catalogFor(appRoot);
    registry.setConfig({
      packages: ["@acme/code-plugin"],
      inlineManifests: [
        { packageName: "@acme/code-plugin", manifest: CODE_PLUGIN_MANIFEST },
      ],
    });

    expect(registry.getMigrationRoots()).toEqual([
      { pluginName: "code-plugin", dir: migrationsRoot },
    ]);
  });

  it("reloads inline migration roots when package metadata changes", async () => {
    const appRoot = await createAppRoot("junior-plugin-migration-reload-");
    const pluginRoot = packageDir(appRoot, "@acme/code-plugin");
    const migrationsRoot = path.join(pluginRoot, "migrations");
    // A package needs plugin content to load before it has migrations.
    await fs.mkdir(path.join(pluginRoot, "skills"), { recursive: true });

    const registry = catalogFor(appRoot);
    registry.setConfig({
      packages: ["@acme/code-plugin"],
      inlineManifests: [
        { packageName: "@acme/code-plugin", manifest: CODE_PLUGIN_MANIFEST },
      ],
    });

    expect(registry.getMigrationRoots()).toEqual([]);

    await fs.mkdir(migrationsRoot);

    expect(registry.getMigrationRoots()).toEqual([
      { pluginName: "code-plugin", dir: migrationsRoot },
    ]);
  });

  it("rejects shared package migrations across inline registrations", async () => {
    const appRoot = await createAppRoot("junior-plugin-shared-migrations-");
    const pluginRoot = packageDir(appRoot, "@acme/code-plugin");
    await fs.mkdir(path.join(pluginRoot, "migrations"), { recursive: true });

    const registry = catalogFor(appRoot);
    registry.setConfig({
      packages: ["@acme/code-plugin"],
      inlineManifests: [
        { packageName: "@acme/code-plugin", manifest: CODE_PLUGIN_MANIFEST },
        {
          packageName: "@acme/code-plugin",
          manifest: {
            name: "other-plugin",
            displayName: "Other Plugin",
            description: "Other plugin",
            configKeys: [],
          },
        },
      ],
    });

    expect(() => registry.getMigrationRoots()).toThrow(
      'Plugin "other-plugin" cannot share migrations directory with plugin "code-plugin"',
    );
  });

  it("does not register a skillsDir for local yaml plugins that have no skills directory", async () => {
    const appRoot = await createAppRoot("junior-plugin-no-skills-");
    const pluginsRoot = path.join(appRoot, "plugins");
    // Create a plugin directory with a plugin.yaml but no skills/ subdirectory
    const pluginDir = path.join(pluginsRoot, "rust-toolchain");
    await fs.mkdir(pluginDir, { recursive: true });
    await fs.writeFile(
      path.join(pluginDir, "plugin.yaml"),
      [
        "name: rust-toolchain",
        "display-name: Rust Toolchain",
        "description: Rust toolchain plugin",
      ].join("\n"),
      "utf8",
    );

    const registry = catalogFor(appRoot, [pluginsRoot]);

    expect(registry.getProviders()).toHaveLength(1);
    expect(registry.getProviders()[0]?.manifest.name).toBe("rust-toolchain");
    // No skills directory exists, so the plugin must not contribute a skill root
    expect(registry.getSkillRoots()).toEqual([]);
  });
});
