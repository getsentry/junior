import { execFileSync, fork } from "node:child_process";
import {
  cpSync,
  existsSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import * as z from "zod";
import { resetTestEnv } from "../fixtures/stub-env";
const repoRoot = path.resolve(import.meta.dirname, "../../../..");
const exampleRoot = path.join(repoRoot, "apps/example");
const exampleEntry = path.join(exampleRoot, "server.ts");
const examplePluginsModule = path.join(exampleRoot, "plugins.ts");
const exampleDashboardConfig = path.join(exampleRoot, "dashboard.ts");
const examplePackageJson = path.join(exampleRoot, "package.json");
const exampleRequire = createRequire(exampleEntry);
const exampleAppHost = path.join(
  import.meta.dirname,
  "../fixtures/example-app-host.ts",
);
const exampleDatabaseUrl = "postgres://configured.example.test/neon";
const vercelEnvNames = [
  "VERCEL",
  "VERCEL_ENV",
  "VERCEL_URL",
  "VERCEL_PROJECT_PRODUCTION_URL",
];

function isSamePath(left: string, right: string): boolean {
  try {
    return realpathSync(left) === realpathSync(right);
  } catch {
    return false;
  }
}

async function getExamplePluginPackages(): Promise<string[]> {
  const href = `${pathToFileURL(examplePluginsModule).href}?t=${Date.now()}`;
  const { plugins } = (await import(href)) as {
    plugins: {
      packageNames: string[];
      registrations: Array<{ packageName?: string }>;
    };
  };

  return [
    ...plugins.packageNames,
    ...plugins.registrations.flatMap((plugin) =>
      plugin.packageName ? [plugin.packageName] : [],
    ),
  ];
}

function buildJuniorPackage(): void {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    CI: "true",
    JUNIOR_SKIP_SNAPSHOT: "1",
  };
  delete env["SKILL_DIRS"];

  execFileSync("pnpm", ["--filter", "@sentry/junior", "build"], {
    cwd: repoRoot,
    env,
    stdio: "pipe",
  });

  const installedPackageRoot = path.dirname(
    path.dirname(exampleRequire.resolve("@sentry/junior")),
  );
  const sourceDist = path.join(repoRoot, "packages/junior/dist");
  const installedDist = path.join(installedPackageRoot, "dist");
  if (isSamePath(installedDist, sourceDist)) {
    return;
  }

  rmSync(installedDist, {
    force: true,
    recursive: true,
  });
  cpSync(sourceDist, installedDist, { recursive: true });
}

const exampleResponsesSchema = z.array(
  z.object({ status: z.number(), text: z.string() }),
);

/**
 * Start the example app in its own process, as a host does, and return its
 * response to each request.
 */
async function fetchFromExampleApp(
  requests: Array<RequestInit & { url: string }>,
): Promise<z.infer<typeof exampleResponsesSchema>> {
  const host = fork(exampleAppHost, [exampleEntry, JSON.stringify(requests)], {
    cwd: exampleRoot,
    stdio: ["ignore", "ignore", "pipe", "ipc"],
  });
  let stderr = "";
  host.stderr?.on("data", (chunk) => {
    stderr += chunk;
  });
  try {
    return await new Promise((resolve, reject) => {
      host.once("message", (message) =>
        resolve(exampleResponsesSchema.parse(message)),
      );
      host.once("exit", (code) =>
        reject(new Error(`Example app exited with code ${code}:\n${stderr}`)),
      );
    });
  } finally {
    host.kill();
  }
}

async function importExampleDashboardConfig() {
  const href = `${pathToFileURL(exampleDashboardConfig).href}?t=${Date.now()}`;
  return (await import(href)) as {
    exampleDashboardAuthRequired: () => boolean;
  };
}

function clearVercelEnv(): void {
  for (const name of vercelEnvNames) {
    vi.stubEnv(name, undefined);
  }
}

describe.sequential("example build discovery integration", () => {
  beforeAll(() => {
    buildJuniorPackage();
  }, 60_000);

  beforeEach(() => {
    if (process.env["DATABASE_URL"] === undefined) {
      vi.stubEnv("DATABASE_URL", exampleDatabaseUrl);
    }
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("only disables dashboard auth for local development outside Vercel", async () => {
    const config = await importExampleDashboardConfig();

    resetTestEnv({ NODE_ENV: "development" });
    clearVercelEnv();
    expect(config.exampleDashboardAuthRequired()).toBe(false);

    resetTestEnv({
      NODE_ENV: "development",
      VERCEL: "1",
    });
    expect(config.exampleDashboardAuthRequired()).toBe(true);

    resetTestEnv({
      NODE_ENV: "development",
      VERCEL: "1",
      VERCEL_ENV: "development",
    });
    expect(config.exampleDashboardAuthRequired()).toBe(false);

    resetTestEnv({
      JUNIOR_DASHBOARD_AUTH_REQUIRED: "false",
    });
    clearVercelEnv();
    expect(config.exampleDashboardAuthRequired()).toBe(false);

    resetTestEnv({
      JUNIOR_DASHBOARD_AUTH_REQUIRED: "false",
      VERCEL: "1",
    });
    expect(config.exampleDashboardAuthRequired()).toBe(true);

    resetTestEnv({
      NODE_ENV: "development",
      JUNIOR_DASHBOARD_AUTH_REQUIRED: "true",
    });
    clearVercelEnv();
    expect(config.exampleDashboardAuthRequired()).toBe(true);

    resetTestEnv({ NODE_ENV: "production" });
    clearVercelEnv();
    expect(config.exampleDashboardAuthRequired()).toBe(true);

    vi.unstubAllEnvs();
    vi.stubEnv("NODE_ENV", undefined);
    clearVercelEnv();
    expect(config.exampleDashboardAuthRequired()).toBe(true);
  });

  it("does not include top-level Vercel api source files", () => {
    expect(existsSync(path.join(exampleRoot, "api"))).toBe(false);
  });

  it("runs deployment build guards around the Vercel app build", () => {
    const packageJson = JSON.parse(
      readFileSync(examplePackageJson, "utf8"),
    ) as {
      scripts?: Record<string, string>;
    };

    // Builds every workspace package that the app depends on.
    expect(packageJson.scripts?.["prebuild"]).toBe(
      'pnpm --filter "@sentry/junior-example^..." run build',
    );
    expect(packageJson.scripts?.["postbuild"]).toBe(
      "node scripts/check-vercel-output.mjs",
    );
  });

  it("serves built health and recognizes the sentry oauth callback route", async () => {
    vi.stubEnv(
      "JUNIOR_PLUGIN_PACKAGES",
      JSON.stringify(await getExamplePluginPackages()),
    );

    const [health, oauth] = await fetchFromExampleApp([
      { url: "http://localhost/health" },
      { url: "http://localhost/api/oauth/callback/sentry" },
    ]);

    expect(health?.status).toBe(200);
    expect(JSON.parse(health?.text ?? "")).toMatchObject({
      status: "ok",
      service: "junior",
    });
    expect(oauth?.status).toBe(400);
    expect(oauth?.text).toContain("missing required parameters");
  }, 15_000);

  it("routes the queue consumer endpoint through the app", async () => {
    vi.stubEnv(
      "JUNIOR_PLUGIN_PACKAGES",
      JSON.stringify(await getExamplePluginPackages()),
    );

    const [response] = await fetchFromExampleApp([
      {
        url: "http://localhost/api/internal/agent/continue",
        method: "POST",
        body: "{}",
        headers: {
          "content-type": "application/json",
        },
      },
    ]);

    expect(response?.status).toBe(400);
    expect(response?.text).toContain("Invalid content type");
  }, 15_000);

  it("does not expose discovery state from the public example app", async () => {
    const packageNames = await getExamplePluginPackages();
    vi.stubEnv("JUNIOR_PLUGIN_PACKAGES", JSON.stringify(packageNames));

    const [response] = await fetchFromExampleApp([
      { url: "http://localhost/api/info" },
    ]);

    expect(response?.status).toBe(404);
  }, 15_000);
});
