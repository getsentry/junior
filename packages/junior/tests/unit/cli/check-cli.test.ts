import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCheck } from "@/cli/check";

const tempRoots: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempRoots.push(dir);
  return dir;
}

function writeFile(targetPath: string, contents: string): void {
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  fs.writeFileSync(targetPath, contents, "utf8");
}

function writeAppFiles(repoRoot: string): void {
  const appDir = path.join(repoRoot, "app");
  fs.mkdirSync(appDir, { recursive: true });
  writeFile(path.join(appDir, "SOUL.md"), "soul");
  writeFile(path.join(appDir, "WORLD.md"), "world");
  writeFile(path.join(appDir, "DESCRIPTION.md"), "description");
}

afterEach(() => {
  for (const root of tempRoots.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

describe("check cli", () => {
  it("validates local plugins and skills from an explicit repo root", async () => {
    const repoRoot = makeTempDir("junior-validate-");
    writeAppFiles(repoRoot);
    writeFile(
      path.join(repoRoot, "app", "plugins", "demo", "plugin.yaml"),
      [
        "name: demo",
        "display-name: Demo",
        "description: Demo plugin",
        "config-keys:",
        "  - repo",
        "target:",
        "  type: repo",
        "  config-key: repo",
        "",
      ].join("\n"),
    );
    writeFile(
      path.join(
        repoRoot,
        "app",
        "plugins",
        "demo",
        "skills",
        "demo-helper",
        "SKILL.md",
      ),
      [
        "---",
        "name: demo-helper",
        "display-name: Demo Helper",
        "description: Help with demo tasks.",
        "---",
        "",
        "Use this skill.",
        "",
      ].join("\n"),
    );
    writeFile(
      path.join(repoRoot, "app", "skills", "repo-local", "SKILL.md"),
      [
        "---",
        "name: repo-local",
        "display-name: Repo Local",
        "description: Help with repo-local tasks.",
        "---",
        "",
        "Use this skill.",
        "",
      ].join("\n"),
    );

    const lines: string[] = [];
    await runCheck(repoRoot, {
      info: (line) => lines.push(line),
      warn: (line) => lines.push(line),
      error: (line) => lines.push(line),
    });

    expect(lines).toEqual([
      `Checking ${repoRoot}`,
      "✓ app files",
      "✓ plugin demo",
      "  └─ ✓ skill demo-helper",
      "✓ app skills",
      "  └─ ✓ skill repo-local",
      "✓ Validation passed (1 plugin manifest, 2 skill directories checked).",
    ]);
  });

  it("ignores plugin manifests outside app/plugins", async () => {
    const repoRoot = makeTempDir("junior-validate-invalid-plugin-");
    writeFile(
      path.join(repoRoot, "plugins", "demo", "plugin.yaml"),
      "name: Demo\n",
    );

    const lines: string[] = [];
    await runCheck(repoRoot, {
      info: (line) => lines.push(line),
      warn: (line) => lines.push(line),
      error: (line) => lines.push(line),
    });

    expect(lines).toEqual([
      `Checking ${repoRoot}`,
      "✓ Validation passed (0 plugin manifests, 0 skill directories checked).",
    ]);
  });

  it("validates installed packaged plugin manifests and skills", async () => {
    const repoRoot = makeTempDir("junior-validate-packaged-plugin-");
    writeFile(
      path.join(repoRoot, "package.json"),
      JSON.stringify(
        {
          dependencies: {
            "@acme/junior-demo": "1.0.0",
          },
        },
        null,
        2,
      ),
    );
    const packageRoot = path.join(
      repoRoot,
      "node_modules",
      "@acme",
      "junior-demo",
    );
    writeFile(
      path.join(packageRoot, "package.json"),
      JSON.stringify({ name: "@acme/junior-demo", version: "1.0.0" }),
    );
    writeFile(
      path.join(packageRoot, "plugin.yaml"),
      [
        "name: demo",
        "display-name: Demo",
        "description: Demo packaged plugin",
        "",
      ].join("\n"),
    );
    writeFile(
      path.join(packageRoot, "skills", "demo-helper", "SKILL.md"),
      [
        "---",
        "name: demo-helper",
        "display-name: Demo Helper",
        "description: Help with packaged demo tasks.",
        "---",
        "",
        "Use this skill.",
        "",
      ].join("\n"),
    );

    const lines: string[] = [];
    await runCheck(repoRoot, {
      info: (line) => lines.push(line),
      warn: (line) => lines.push(line),
      error: (line) => lines.push(line),
    });

    expect(lines).toEqual([
      `Checking ${repoRoot}`,
      "✓ packaged plugin demo (@acme/junior-demo)",
      "  └─ ✓ skill demo-helper",
      "✓ Validation passed (1 plugin manifest, 1 skill directory checked).",
    ]);
  });

  it("fails when app source uses the removed pluginPackages option", async () => {
    const repoRoot = makeTempDir("junior-validate-plugin-packages-option-");
    writeFile(
      path.join(repoRoot, "server.ts"),
      [
        'import { createApp } from "@sentry/junior";',
        "",
        "export default await createApp({",
        '  pluginPackages: ["@acme/junior-demo"],',
        "});",
        "",
      ].join("\n"),
    );

    const lines: string[] = [];
    await expect(
      runCheck(repoRoot, {
        info: (line) => lines.push(line),
        warn: (line) => lines.push(line),
        error: (line) => lines.push(line),
      }),
    ).rejects.toThrow(
      "Validation failed (1 error, 0 plugin manifests, 0 skill directories checked).",
    );

    expect(
      lines.some((line) =>
        line.includes(
          "pluginPackages is no longer supported. Export a defineJuniorPlugins(...) set",
        ),
      ),
    ).toBe(true);
  });

  it("fails when app source uses the removed plugins.packages option", async () => {
    const repoRoot = makeTempDir("junior-validate-plugins-packages-option-");
    writeFile(
      path.join(repoRoot, "nitro.config.ts"),
      [
        'import { juniorNitro } from "@sentry/junior/nitro";',
        "",
        "export default {",
        "  modules: [",
        "    juniorNitro({",
        "      plugins: { packages: ['@acme/junior-demo'] },",
        "    }),",
        "  ],",
        "};",
        "",
      ].join("\n"),
    );

    const lines: string[] = [];
    await expect(
      runCheck(repoRoot, {
        info: (line) => lines.push(line),
        warn: (line) => lines.push(line),
        error: (line) => lines.push(line),
      }),
    ).rejects.toThrow(
      "Validation failed (1 error, 0 plugin manifests, 0 skill directories checked).",
    );

    expect(
      lines.some((line) =>
        line.includes(
          "plugins.packages is no longer supported. Export a defineJuniorPlugins(...) set",
        ),
      ),
    ).toBe(true);
  });

  it("fails when a Junior Nitro app does not install juniorNitro", async () => {
    const repoRoot = makeTempDir("junior-validate-missing-nitro-module-");
    writeFile(
      path.join(repoRoot, "package.json"),
      JSON.stringify(
        {
          dependencies: {
            "@sentry/junior": "1.0.0",
          },
        },
        null,
        2,
      ),
    );
    writeFile(
      path.join(repoRoot, "nitro.config.ts"),
      [
        'import { defineConfig } from "nitro";',
        "",
        "export default defineConfig({",
        '  preset: "vercel",',
        "});",
        "",
      ].join("\n"),
    );

    const lines: string[] = [];
    await expect(
      runCheck(repoRoot, {
        info: (line) => lines.push(line),
        warn: (line) => lines.push(line),
        error: (line) => lines.push(line),
      }),
    ).rejects.toThrow(
      "Validation failed (1 error, 0 plugin manifests, 0 skill directories checked).",
    );

    expect(lines).toContain("✖ deployment config");
    expect(
      lines.some((line) =>
        line.includes(
          "missing juniorNitro(). The Nitro module emits the Vercel queue trigger and heartbeat cron",
        ),
      ),
    ).toBe(true);
  });

  it("fails when Vercel config targets the legacy queue source file", async () => {
    const repoRoot = makeTempDir("junior-validate-legacy-vercel-function-");
    writeFile(
      path.join(repoRoot, "vercel.json"),
      JSON.stringify(
        {
          framework: "nitro",
          functions: {
            "api/internal/agent/continue.ts": {
              maxDuration: 300,
              experimentalTriggers: [
                {
                  type: "queue/v2beta",
                  topic: "junior_conversation_work",
                },
              ],
            },
          },
        },
        null,
        2,
      ),
    );

    const lines: string[] = [];
    await expect(
      runCheck(repoRoot, {
        info: (line) => lines.push(line),
        warn: (line) => lines.push(line),
        error: (line) => lines.push(line),
      }),
    ).rejects.toThrow(
      "Validation failed (1 error, 0 plugin manifests, 0 skill directories checked).",
    );

    expect(lines).toContain("✖ deployment config");
    expect(
      lines.some((line) =>
        line.includes(
          "functions.api/internal/agent/continue.ts targets a source file that Nitro does not deploy",
        ),
      ),
    ).toBe(true);
  });

  it("warns when Vercel config still declares the root heartbeat cron", async () => {
    const repoRoot = makeTempDir("junior-validate-root-heartbeat-cron-");
    writeFile(
      path.join(repoRoot, "package.json"),
      JSON.stringify(
        {
          dependencies: {
            "@sentry/junior": "1.0.0",
          },
        },
        null,
        2,
      ),
    );
    writeFile(
      path.join(repoRoot, "nitro.config.ts"),
      [
        'import { defineConfig } from "nitro";',
        'import { juniorNitro } from "@sentry/junior/nitro";',
        "",
        "export default defineConfig({",
        '  preset: "vercel",',
        "  modules: [juniorNitro()],",
        "});",
        "",
      ].join("\n"),
    );
    writeFile(
      path.join(repoRoot, "vercel.json"),
      JSON.stringify(
        {
          framework: "nitro",
          crons: [
            {
              path: "/api/internal/heartbeat",
              schedule: "* * * * *",
            },
          ],
        },
        null,
        2,
      ),
    );

    const lines: string[] = [];
    await runCheck(repoRoot, {
      info: (line) => lines.push(line),
      warn: (line) => lines.push(line),
      error: (line) => lines.push(line),
    });

    expect(lines).toContain("⚠ deployment config");
    expect(
      lines.some((line) =>
        line.includes(
          "/api/internal/heartbeat cron is now emitted by juniorNitro()",
        ),
      ),
    ).toBe(true);
  });

  it("warns when app configDefaults references an unregistered plugin key", async () => {
    const repoRoot = makeTempDir("junior-validate-config-defaults-");
    writeFile(
      path.join(repoRoot, "package.json"),
      JSON.stringify(
        {
          dependencies: {
            "@acme/junior-demo": "1.0.0",
          },
        },
        null,
        2,
      ),
    );
    const packageRoot = path.join(
      repoRoot,
      "node_modules",
      "@acme",
      "junior-demo",
    );
    writeFile(
      path.join(packageRoot, "package.json"),
      JSON.stringify({ name: "@acme/junior-demo", version: "1.0.0" }),
    );
    writeFile(
      path.join(packageRoot, "plugin.yaml"),
      [
        "name: demo",
        "display-name: Demo",
        "description: Demo packaged plugin",
        "config-keys:",
        "  - org",
        "",
      ].join("\n"),
    );
    writeFile(
      path.join(repoRoot, "server.ts"),
      [
        'import { createApp } from "@sentry/junior";',
        "",
        "export default await createApp({",
        "  configDefaults: {",
        '    "sentry.org": "sentry",',
        "  },",
        "});",
        "",
      ].join("\n"),
    );

    const lines: string[] = [];
    await runCheck(repoRoot, {
      info: (line) => lines.push(line),
      warn: (line) => lines.push(line),
      error: (line) => lines.push(line),
    });

    expect(
      lines.some((line) =>
        line.includes(
          'configDefaults key "sentry.org" is not a registered plugin config key',
        ),
      ),
    ).toBe(true);
    expect(lines.at(-1)).toContain(
      "Validation passed (1 plugin manifest, 0 skill directories checked).",
    );
  });

  it("accepts configDefaults from JS-defined packaged plugin manifests", async () => {
    const repoRoot = makeTempDir("junior-validate-js-plugin-defaults-");
    writeFile(
      path.join(repoRoot, "package.json"),
      JSON.stringify(
        {
          dependencies: {
            "@acme/junior-github": "1.0.0",
            "@acme/junior-sentry": "1.0.0",
          },
        },
        null,
        2,
      ),
    );
    const githubPackageRoot = path.join(
      repoRoot,
      "node_modules",
      "@acme",
      "junior-github",
    );
    writeFile(
      path.join(githubPackageRoot, "package.json"),
      JSON.stringify({
        name: "@acme/junior-github",
        version: "1.0.0",
        type: "module",
        exports: { ".": { default: "./index.js" } },
      }),
    );
    writeFile(
      path.join(githubPackageRoot, "index.js"),
      [
        "export function githubPlugin() {",
        "  return {",
        '    name: "github",',
        "    manifest: {",
        '      name: "github",',
        '      displayName: "GitHub",',
        '      description: "GitHub plugin",',
        '      configKeys: ["org", "repo"],',
        "    },",
        "  };",
        "}",
        "",
      ].join("\n"),
    );
    fs.mkdirSync(path.join(githubPackageRoot, "skills"), { recursive: true });

    const sentryPackageRoot = path.join(
      repoRoot,
      "node_modules",
      "@acme",
      "junior-sentry",
    );
    writeFile(
      path.join(sentryPackageRoot, "package.json"),
      JSON.stringify({ name: "@acme/junior-sentry", version: "1.0.0" }),
    );
    writeFile(
      path.join(sentryPackageRoot, "plugin.yaml"),
      [
        "name: sentry",
        "display-name: Sentry",
        "description: Sentry plugin",
        "config-keys:",
        "  - org",
        "",
      ].join("\n"),
    );
    writeFile(
      path.join(repoRoot, "server.ts"),
      [
        'import { createApp } from "@sentry/junior";',
        "",
        "export default await createApp({",
        "  configDefaults: {",
        '    "github.org": "getsentry",',
        '    "sentry.org": "sentry",',
        "  },",
        "});",
        "",
      ].join("\n"),
    );

    const lines: string[] = [];
    await runCheck(repoRoot, {
      info: (line) => lines.push(line),
      warn: (line) => lines.push(line),
      error: (line) => lines.push(line),
    });

    expect(lines).toEqual([
      `Checking ${repoRoot}`,
      "✓ packaged plugin github (@acme/junior-github)",
      "✓ packaged plugin sentry (@acme/junior-sentry)",
      "✓ Validation passed (2 plugin manifests, 0 skill directories checked).",
    ]);
  });

  it.each([
    {
      name: "a packaged plugin cannot be imported",
      source: 'throw new Error("missing peer dependency");',
      error: "index.js: missing peer dependency",
    },
    {
      name: "a packaged plugin factory throws",
      source: [
        "export function brokenPlugin() {",
        '  throw new Error("factory exploded");',
        "}",
      ].join("\n"),
      error: "index.js#brokenPlugin: factory exploded",
    },
  ])("fails when $name", async ({ source, error }) => {
    const repoRoot = makeTempDir("junior-validate-broken-js-plugin-");
    writeFile(
      path.join(repoRoot, "package.json"),
      JSON.stringify({ dependencies: { "@acme/junior-broken": "1.0.0" } }),
    );
    const packageRoot = path.join(
      repoRoot,
      "node_modules",
      "@acme",
      "junior-broken",
    );
    writeFile(
      path.join(packageRoot, "package.json"),
      JSON.stringify({
        name: "@acme/junior-broken",
        version: "1.0.0",
        type: "module",
        exports: { ".": { default: "./index.js" } },
      }),
    );
    writeFile(path.join(packageRoot, "index.js"), `${source}\n`);
    fs.mkdirSync(path.join(packageRoot, "skills"), { recursive: true });

    const lines: string[] = [];
    await expect(
      runCheck(repoRoot, {
        info: (line) => lines.push(line),
        warn: (line) => lines.push(line),
        error: (line) => lines.push(line),
      }),
    ).rejects.toThrow(
      "Validation failed (1 error, 1 plugin manifest, 0 skill directories checked).",
    );

    expect(lines).toContain(`✖ error: ${path.join(packageRoot, error)}`);
  });

  it("does not import the core package as a plugin", async () => {
    const repoRoot = makeTempDir("junior-validate-core-package-");
    writeFile(
      path.join(repoRoot, "package.json"),
      JSON.stringify({ dependencies: { "@sentry/junior": "1.0.0" } }),
    );
    const packageRoot = path.join(
      repoRoot,
      "node_modules",
      "@sentry",
      "junior",
    );
    writeFile(
      path.join(packageRoot, "package.json"),
      JSON.stringify({
        name: "@sentry/junior",
        version: "1.0.0",
        type: "module",
      }),
    );
    writeFile(
      path.join(packageRoot, "index.js"),
      'throw new Error("DATABASE_URL is required");\n',
    );
    fs.mkdirSync(path.join(packageRoot, "skills"), { recursive: true });

    const lines: string[] = [];
    await runCheck(repoRoot, {
      info: (line) => lines.push(line),
      warn: (line) => lines.push(line),
      error: (line) => lines.push(line),
    });

    expect(lines).toContain(
      "✓ Validation passed (0 plugin manifests, 0 skill directories checked).",
    );
  });

  it("warns when official plugin package versions differ from core", async () => {
    const repoRoot = makeTempDir("junior-validate-version-skew-");
    writeFile(
      path.join(repoRoot, "package.json"),
      JSON.stringify(
        {
          dependencies: {
            "@sentry/junior": "^0.43.0",
            "@sentry/junior-github": "^0.42.0",
          },
        },
        null,
        2,
      ),
    );
    writeFile(
      path.join(repoRoot, "node_modules", "@sentry", "junior", "package.json"),
      JSON.stringify({ name: "@sentry/junior", version: "0.43.0" }),
    );
    writeFile(
      path.join(
        repoRoot,
        "node_modules",
        "@sentry",
        "junior-github",
        "package.json",
      ),
      JSON.stringify({ name: "@sentry/junior-github", version: "0.42.0" }),
    );
    fs.mkdirSync(
      path.join(repoRoot, "node_modules", "@sentry", "junior-github", "skills"),
      { recursive: true },
    );

    const lines: string[] = [];
    await runCheck(repoRoot, {
      info: (line) => lines.push(line),
      warn: (line) => lines.push(line),
      error: (line) => lines.push(line),
    });

    expect(lines).toEqual([
      `Checking ${repoRoot}`,
      `⚠ warning: ${path.join(repoRoot, "package.json")}: @sentry/junior-github version 0.42.0 does not match @sentry/junior version 0.43.0`,
      "✓ Validation passed (0 plugin manifests, 0 skill directories checked).",
    ]);
  });

  it("skips app file validation for unrelated app directories", async () => {
    const repoRoot = makeTempDir("junior-validate-empty-app-");
    fs.mkdirSync(path.join(repoRoot, "app"), { recursive: true });

    const lines: string[] = [];
    await runCheck(repoRoot, {
      info: (line) => lines.push(line),
      warn: (line) => lines.push(line),
      error: (line) => lines.push(line),
    });

    expect(lines).toEqual([
      `Checking ${repoRoot}`,
      "✓ Validation passed (0 plugin manifests, 0 skill directories checked).",
    ]);
  });

  it("skips deployment config validation for unrelated Vercel projects", async () => {
    const repoRoot = makeTempDir("junior-validate-unrelated-vercel-");
    writeFile(path.join(repoRoot, "vercel.json"), "{ invalid");

    const lines: string[] = [];
    await runCheck(repoRoot, {
      info: (line) => lines.push(line),
      warn: (line) => lines.push(line),
      error: (line) => lines.push(line),
    });

    expect(lines).toEqual([
      `Checking ${repoRoot}`,
      "✓ Validation passed (0 plugin manifests, 0 skill directories checked).",
    ]);
  });

  it("only checks skill directories under app and plugin skill roots", async () => {
    const repoRoot = makeTempDir("junior-validate-duplicate-skill-");
    writeAppFiles(repoRoot);
    writeFile(
      path.join(repoRoot, "skills", "shared-skill", "SKILL.md"),
      [
        "---",
        "name: shared-skill",
        "display-name: Shared Skill",
        "description: Shared skill.",
        "---",
        "",
        "Use this skill.",
        "",
      ].join("\n"),
    );
    writeFile(
      path.join(repoRoot, "app", "plugins", "demo", "plugin.yaml"),
      ["name: demo", "display-name: Demo", "description: Demo plugin", ""].join(
        "\n",
      ),
    );
    writeFile(
      path.join(
        repoRoot,
        "app",
        "plugins",
        "demo",
        "skills",
        "shared-skill",
        "SKILL.md",
      ),
      [
        "---",
        "name: shared-skill",
        "display-name: Shared Skill",
        "description: Shared skill again.",
        "---",
        "",
        "Use this skill.",
        "",
      ].join("\n"),
    );

    const lines: string[] = [];
    await runCheck(repoRoot, {
      info: (line) => lines.push(line),
      warn: (line) => lines.push(line),
      error: (line) => lines.push(line),
    });

    expect(lines).toEqual([
      `Checking ${repoRoot}`,
      "✓ app files",
      "✓ plugin demo",
      "  └─ ✓ skill shared-skill",
      "✓ Validation passed (1 plugin manifest, 1 skill directory checked).",
    ]);
  });

  it("fails when skill uses-config frontmatter is present", async () => {
    const repoRoot = makeTempDir("junior-validate-uses-config-");
    writeAppFiles(repoRoot);
    writeFile(
      path.join(repoRoot, "app", "plugins", "demo", "plugin.yaml"),
      ["name: demo", "display-name: Demo", "description: Demo plugin", ""].join(
        "\n",
      ),
    );
    writeFile(
      path.join(repoRoot, "app", "skills", "repo-local", "SKILL.md"),
      [
        "---",
        "name: repo-local",
        "display-name: Repo Local",
        "description: Help with repo-local tasks.",
        "uses-config: demo.repo",
        "---",
        "",
        "Use this skill.",
        "",
      ].join("\n"),
    );

    await expect(
      runCheck(repoRoot, {
        info: () => undefined,
        warn: () => undefined,
        error: () => undefined,
      }),
    ).rejects.toThrow(
      "Validation failed (1 error, 1 plugin manifest, 1 skill directory checked).",
    );
  });

  it("fails only for the skill that is too long to load whole", async () => {
    const repoRoot = makeTempDir("junior-validate-skill-length-");
    writeAppFiles(repoRoot);
    for (const [name, bodyChars] of [
      ["fits-whole", 15_000],
      ["too-long", 16_000],
    ] as const) {
      writeFile(
        path.join(repoRoot, "app", "skills", name, "SKILL.md"),
        `---\nname: ${name}\ndescription: Help with tasks.\n---\n\n${"a".repeat(bodyChars)}\n`,
      );
    }

    const errors: string[] = [];
    await expect(
      runCheck(repoRoot, {
        info: () => undefined,
        warn: () => undefined,
        error: (line) => errors.push(line),
      }),
    ).rejects.toThrow("Validation failed (1 error");

    expect(errors).toEqual([
      expect.stringMatching(
        /too-long\/SKILL\.md: .* over the 16,000-character tool result cap/,
      ),
    ]);
  });

  it("fails when skill instructions reference harness tool mechanics", async () => {
    const repoRoot = makeTempDir("junior-validate-use-tool-");
    writeAppFiles(repoRoot);
    writeFile(
      path.join(repoRoot, "app", "plugins", "demo", "plugin.yaml"),
      [
        "name: demo",
        "display-name: Demo",
        "description: Demo plugin",
        "mcp:",
        "  url: https://mcp.example.test/mcp",
        "  allowed-tools:",
        "    - demo-search",
        "",
      ].join("\n"),
    );
    writeFile(
      path.join(
        repoRoot,
        "app",
        "plugins",
        "demo",
        "skills",
        "demo-helper",
        "SKILL.md",
      ),
      [
        "---",
        "name: demo-helper",
        "display-name: Demo Helper",
        "description: Help with demo tasks.",
        "---",
        "",
        "Use available_tools, then callMcpTool with the disclosed MCP tool name.",
        "",
      ].join("\n"),
    );

    const lines: string[] = [];
    await expect(
      runCheck(repoRoot, {
        info: (line) => lines.push(line),
        warn: (line) => lines.push(line),
        error: (line) => lines.push(line),
      }),
    ).rejects.toThrow(
      "Validation failed (1 error, 1 plugin manifest, 1 skill directory checked).",
    );

    expect(
      lines.some((line) =>
        line.includes(
          "skill instructions must not hardcode harness tool-discovery or MCP dispatcher mechanics",
        ),
      ),
    ).toBe(true);
  });

  it("fails when local plugins share a provider domain", async () => {
    const repoRoot = makeTempDir("junior-validate-duplicate-domain-");
    writeAppFiles(repoRoot);
    for (const pluginName of ["alpha", "beta"]) {
      writeFile(
        path.join(repoRoot, "app", "plugins", pluginName, "plugin.yaml"),
        [
          `name: ${pluginName}`,
          `display-name: ${pluginName === "alpha" ? "Alpha" : "Beta"}`,
          `${pluginName === "alpha" ? "description: Alpha" : "description: Beta"} plugin`,
          "credentials:",
          "  type: oauth-bearer",
          "  domains:",
          "    - api.example.com",
          `  auth-token-env: ${pluginName.toUpperCase()}_AUTH_TOKEN`,
          "",
        ].join("\n"),
      );
    }

    const lines: string[] = [];
    await expect(
      runCheck(repoRoot, {
        info: (line) => lines.push(line),
        warn: (line) => lines.push(line),
        error: (line) => lines.push(line),
      }),
    ).rejects.toThrow(
      "Validation failed (1 error, 2 plugin manifests, 0 skill directories checked).",
    );

    expect(
      lines.some((line) =>
        line.includes('duplicate provider domain "api.example.com"'),
      ),
    ).toBe(true);
  });
});
