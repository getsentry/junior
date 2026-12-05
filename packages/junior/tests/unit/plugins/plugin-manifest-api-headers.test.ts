import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { resolvePluginCommandEnv } from "@/chat/plugins/command-env";
import { parsePluginManifest } from "@/chat/plugins/manifest";
import { createTestAppContext } from "../../fixtures/app-context";

describe("plugin manifest API headers", () => {
  it("parses plugin-level API headers with literal and env-backed values", () => {
    const manifest = parsePluginManifest(
      [
        "name: example",
        "display-name: Example",
        "description: Example API access",
        "env-vars:",
        "  EXAMPLE_AUTH_HEADER:",
        "domains:",
        "  - api.example.com",
        "api-headers:",
        '  Authorization: "${EXAMPLE_AUTH_HEADER}"',
        '  Content-Type: "text/plain"',
      ].join("\n"),
      "/tmp/example",
    );

    expect(manifest.credentials).toBeUndefined();
    expect(manifest.domains).toEqual(["api.example.com"]);
    expect(manifest.apiHeaders).toEqual({
      Authorization: "${EXAMPLE_AUTH_HEADER}",
      "Content-Type": "text/plain",
    });
  });

  it("parses command env with literals and default-backed env references", () => {
    const manifest = parsePluginManifest(
      [
        "name: example",
        "display-name: Example",
        "description: Example API access",
        "env-vars:",
        "  EXAMPLE_AUTH_HEADER:",
        "  EXAMPLE_SITE:",
        "    default: example.com",
        "domains:",
        "  - api.example.com",
        "api-headers:",
        '  Authorization: "${EXAMPLE_AUTH_HEADER}"',
        "command-env:",
        "  EXAMPLE_API_KEY: host_managed_credential",
        '  EXAMPLE_SITE: "${EXAMPLE_SITE}"',
      ].join("\n"),
      "/tmp/example",
    );

    expect(manifest.commandEnv).toEqual({
      EXAMPLE_API_KEY: "host_managed_credential",
      EXAMPLE_SITE: "example.com",
    });
  });

  it("parses command env with host env references", () => {
    const manifest = parsePluginManifest(
      [
        "name: example",
        "display-name: Example",
        "description: Example API access",
        "env-vars:",
        "  EXAMPLE_BOT_EMAIL:",
        "    expose-to-command-env: true",
        "credentials:",
        "  type: oauth-bearer",
        "  domains:",
        "    - api.example.com",
        "  auth-token-env: EXAMPLE_TOKEN",
        "command-env:",
        '  GIT_AUTHOR_EMAIL: "${EXAMPLE_BOT_EMAIL}"',
      ].join("\n"),
      "/tmp/example",
    );

    expect(manifest.envVars?.["EXAMPLE_BOT_EMAIL"]).toEqual({
      exposeToCommandEnv: true,
    });
    expect(manifest.commandEnv).toEqual({
      GIT_AUTHOR_EMAIL: "${EXAMPLE_BOT_EMAIL}",
    });
  });

  it("parses the packaged Datadog manifest", () => {
    const manifestPath = path.resolve(
      process.cwd(),
      "../junior-datadog/plugin.yaml",
    );
    const manifest = parsePluginManifest(
      readFileSync(manifestPath, "utf8"),
      path.dirname(manifestPath),
    );

    expect(manifest.name).toBe("datadog");
    expect(manifest.apiHeaders).toEqual({
      "DD-API-KEY": "${DATADOG_API_KEY}",
      "DD-APPLICATION-KEY": "${DATADOG_APP_KEY}",
    });
    expect(manifest.commandEnv).toEqual({
      DD_API_KEY: "host_managed_credential",
      DD_APP_KEY: "host_managed_credential",
      DD_SITE: "datadoghq.com",
      DD_READ_ONLY: "1",
      FORCE_AGENT_MODE: "1",
    });
    expect(manifest.runtimePostinstall).toHaveLength(1);
  });

  it("registers the packaged GitHub command env host bindings", async () => {
    const { githubPlugin } = await import("@sentry/junior-github");
    const manifest = githubPlugin().manifest;

    expect(manifest.domains).toEqual([
      "api.github.com",
      "github.com",
      "uploads.github.com",
    ]);
    expect(manifest.credentials).toBeUndefined();
    expect(manifest.envVars).toMatchObject({
      GITHUB_APP_CLIENT_ID: {},
      GITHUB_APP_CLIENT_SECRET: {},
      GITHUB_APP_ID: {},
      GITHUB_APP_PRIVATE_KEY: {},
      GITHUB_INSTALLATION_ID: {},
      GITHUB_APP_BOT_NAME: { exposeToCommandEnv: true },
      GITHUB_APP_BOT_EMAIL: { exposeToCommandEnv: true },
    });
    expect(
      Object.entries(manifest.envVars ?? {})
        .filter(([, declaration]) => declaration.exposeToCommandEnv)
        .map(([name]) => name)
        .sort(),
    ).toEqual(["GITHUB_APP_BOT_EMAIL", "GITHUB_APP_BOT_NAME"]);
    expect(manifest.commandEnv).toMatchObject({
      GIT_COMMITTER_NAME: "${GITHUB_APP_BOT_NAME}",
      GIT_COMMITTER_EMAIL: "${GITHUB_APP_BOT_EMAIL}",
      GITHUB_TOKEN: "ghp_host_managed_credential",
    });
  });

  it("leaves defaultless command env references for runtime host binding", () => {
    const manifest = parsePluginManifest(
      [
        "name: example",
        "display-name: Example",
        "description: Example API access",
        "env-vars:",
        "  EXAMPLE_BOT_EMAIL:",
        "    expose-to-command-env: true",
        "credentials:",
        "  type: oauth-bearer",
        "  domains:",
        "    - api.example.com",
        "  auth-token-env: EXAMPLE_TOKEN",
        "command-env:",
        '  GIT_AUTHOR_EMAIL: "${EXAMPLE_BOT_EMAIL}"',
      ].join("\n"),
      "/tmp/example",
    );

    expect(manifest.commandEnv).toEqual({
      GIT_AUTHOR_EMAIL: "${EXAMPLE_BOT_EMAIL}",
    });
  });

  it("rejects unknown env var declaration fields", () => {
    expect(() =>
      parsePluginManifest(
        [
          "name: example",
          "display-name: Example",
          "description: Example API access",
          "env-vars:",
          "  EXAMPLE_BOT_EMAIL:",
          "    unexpected: true",
          "credentials:",
          "  type: oauth-bearer",
          "  domains:",
          "    - api.example.com",
          "  auth-token-env: EXAMPLE_TOKEN",
          "command-env:",
          '  GIT_AUTHOR_EMAIL: "${EXAMPLE_BOT_EMAIL}"',
        ].join("\n"),
        "/tmp/example",
      ),
    ).toThrow("Plugin example env-vars.EXAMPLE_BOT_EMAIL");
  });

  it("rejects command env references that reuse API header env vars", () => {
    expect(() =>
      parsePluginManifest(
        [
          "name: example",
          "display-name: Example",
          "description: Example API access",
          "env-vars:",
          "  EXAMPLE_AUTH_HEADER:",
          "domains:",
          "  - api.example.com",
          "api-headers:",
          '  Authorization: "${EXAMPLE_AUTH_HEADER}"',
          "command-env:",
          '  EXAMPLE_TOKEN: "${EXAMPLE_AUTH_HEADER}"',
        ].join("\n"),
        "/tmp/example",
      ),
    ).toThrow(
      "Plugin example command-env.EXAMPLE_TOKEN references env var EXAMPLE_AUTH_HEADER, but credential/API header env vars must stay host-only",
    );
  });

  it("rejects command env references that reuse credential env vars", () => {
    expect(() =>
      parsePluginManifest(
        [
          "name: example",
          "display-name: Example",
          "description: Example API access",
          "env-vars:",
          "  EXAMPLE_TOKEN:",
          "credentials:",
          "  type: oauth-bearer",
          "  domains:",
          "    - api.example.com",
          "  auth-token-env: EXAMPLE_TOKEN",
          "command-env:",
          '  EXAMPLE_TOKEN: "${EXAMPLE_TOKEN}"',
        ].join("\n"),
        "/tmp/example",
      ),
    ).toThrow(
      "Plugin example command-env.EXAMPLE_TOKEN references env var EXAMPLE_TOKEN, but credential/API header env vars must stay host-only",
    );
  });

  it("rejects command env references that reuse OAuth env vars", () => {
    expect(() =>
      parsePluginManifest(
        [
          "name: example",
          "display-name: Example",
          "description: Example API access",
          "env-vars:",
          "  EXAMPLE_CLIENT_SECRET:",
          "credentials:",
          "  type: oauth-bearer",
          "  domains:",
          "    - api.example.com",
          "  auth-token-env: EXAMPLE_TOKEN",
          "oauth:",
          "  client-id-env: EXAMPLE_CLIENT_ID",
          "  client-secret-env: EXAMPLE_CLIENT_SECRET",
          "  authorize-endpoint: https://example.com/oauth/authorize",
          "  token-endpoint: https://example.com/oauth/token",
          "command-env:",
          '  EXAMPLE_SECRET: "${EXAMPLE_CLIENT_SECRET}"',
        ].join("\n"),
        "/tmp/example",
      ),
    ).toThrow(
      "Plugin example command-env.EXAMPLE_SECRET references env var EXAMPLE_CLIENT_SECRET, but credential/API header env vars must stay host-only",
    );
  });

  it("resolves standalone command env from explicitly exposed host env references", () => {
    const manifest = parsePluginManifest(
      [
        "name: example",
        "display-name: Example",
        "description: Example CLI access",
        "env-vars:",
        "  EXAMPLE_SAFE_TOKEN:",
        "    expose-to-command-env: true",
        "command-env:",
        '  EXAMPLE_SAFE_TOKEN: "${EXAMPLE_SAFE_TOKEN}"',
        '  EXAMPLE_MODE: "readonly"',
      ].join("\n"),
      "/tmp/example",
    );

    expect(manifest.credentials).toBeUndefined();
    expect(manifest.apiHeaders).toBeUndefined();
    const app = createTestAppContext({
      env: { EXAMPLE_SAFE_TOKEN: "safe-token" },
    });
    expect(resolvePluginCommandEnv(app, manifest)).toEqual({
      EXAMPLE_SAFE_TOKEN: "safe-token",
      EXAMPLE_MODE: "readonly",
    });
  });

  it("rejects command env host env references without explicit exposure", () => {
    expect(() =>
      parsePluginManifest(
        [
          "name: example",
          "display-name: Example",
          "description: Example CLI access",
          "env-vars:",
          "  EXAMPLE_SAFE_TOKEN:",
          "command-env:",
          '  EXAMPLE_SAFE_TOKEN: "${EXAMPLE_SAFE_TOKEN}"',
        ].join("\n"),
        "/tmp/example",
      ),
    ).toThrow(
      "Plugin example command-env.EXAMPLE_SAFE_TOKEN references env var EXAMPLE_SAFE_TOKEN, but env-vars.EXAMPLE_SAFE_TOKEN must set expose-to-command-env: true before host env can be exposed to sandbox",
    );
  });

  it("rejects API headers without domains", () => {
    expect(() =>
      parsePluginManifest(
        [
          "name: example",
          "display-name: Example",
          "description: Example API access",
          "api-headers:",
          '  Content-Type: "text/plain"',
        ].join("\n"),
        "/tmp/example",
      ),
    ).toThrow("Plugin example api-headers requires domains");
  });

  it("accepts credential-backed top-level domains without API headers", () => {
    const manifest = parsePluginManifest(
      [
        "name: example",
        "display-name: Example",
        "description: Example API access",
        "domains:",
        "  - uploads.example.com",
        "credentials:",
        "  type: oauth-bearer",
        "  domains:",
        "    - api.example.com",
        "  auth-token-env: EXAMPLE_TOKEN",
      ].join("\n"),
      "/tmp/example",
    );

    expect(manifest.domains).toEqual(["uploads.example.com"]);
    expect(manifest.apiHeaders).toBeUndefined();
    expect(manifest.credentials).toMatchObject({
      type: "oauth-bearer",
      domains: ["api.example.com"],
      authTokenEnv: "EXAMPLE_TOKEN",
    });
  });

  it("rejects plugin-managed credentials in plugin.yaml", () => {
    expect(() =>
      parsePluginManifest(
        [
          "name: example",
          "display-name: Example",
          "description: Example API access",
          "credentials:",
          "  type: plugin-managed",
          "  domains:",
          "    - api.example.com",
          "  auth-token-env: EXAMPLE_TOKEN",
          "  api-headers:",
          "    X-Api-Version: 2026-01-01",
        ].join("\n"),
        "/tmp/example",
      ),
    ).toThrow(
      'Plugin example has unsupported credentials.type: "plugin-managed"',
    );
  });

  it("reports domains when credentials and headers are missing", () => {
    expect(() =>
      parsePluginManifest(
        [
          "name: example",
          "display-name: Example",
          "description: Example API access",
          "domains:",
          "  - api.example.com",
        ].join("\n"),
        "/tmp/example",
      ),
    ).toThrow("Plugin example domains requires credentials or api-headers");
  });

  it("rejects empty API headers", () => {
    expect(() =>
      parsePluginManifest(
        [
          "name: example",
          "display-name: Example",
          "description: Example API access",
          "domains:",
          "  - api.example.com",
          "api-headers: {}",
        ].join("\n"),
        "/tmp/example",
      ),
    ).toThrow("Plugin example api-headers must contain at least one header");
  });

  it("rejects undeclared API header env vars", () => {
    expect(() =>
      parsePluginManifest(
        [
          "name: example",
          "display-name: Example",
          "description: Example API access",
          "domains:",
          "  - api.example.com",
          "api-headers:",
          '  Authorization: "${EXAMPLE_AUTH_HEADER}"',
        ].join("\n"),
        "/tmp/example",
      ),
    ).toThrow(
      "Plugin example api-headers.Authorization references env var EXAMPLE_AUTH_HEADER which is not declared in env-vars",
    );
  });

  it("rejects API header env vars with defaults", () => {
    expect(() =>
      parsePluginManifest(
        [
          "name: example",
          "display-name: Example",
          "description: Example API access",
          "env-vars:",
          "  EXAMPLE_AUTH_HEADER:",
          '    default: "Basic abc123"',
          "domains:",
          "  - api.example.com",
          "api-headers:",
          '  Authorization: "${EXAMPLE_AUTH_HEADER}"',
        ].join("\n"),
        "/tmp/example",
      ),
    ).toThrow(
      "Plugin example api-headers.Authorization references env var EXAMPLE_AUTH_HEADER, but header env vars must not declare defaults",
    );
  });

  it("rejects undeclared MCP header env vars", () => {
    expect(() =>
      parsePluginManifest(
        [
          "name: example",
          "display-name: Example",
          "description: Example MCP access",
          "mcp:",
          "  url: https://mcp.example.com/mcp",
          "  headers:",
          '    X-Api-Key: "${EXAMPLE_MCP_KEY}"',
        ].join("\n"),
        "/tmp/example",
      ),
    ).toThrow(
      "Plugin example mcp.headers.X-Api-Key references env var EXAMPLE_MCP_KEY which is not declared in env-vars",
    );
  });

  it.each([
    [
      "without a declaration",
      [],
      "Plugin example mcp.auth.private-key-env uses env var EXAMPLE_MCP_PRIVATE_KEY which is not declared in env-vars",
    ],
    [
      "with a default",
      ["env-vars:", "  EXAMPLE_MCP_PRIVATE_KEY:", "    default: unsafe"],
      "Plugin example mcp.auth.private-key-env uses env var EXAMPLE_MCP_PRIVATE_KEY, but host secret env vars must not declare defaults",
    ],
  ])("rejects MCP auth private key env vars %s", (_name, envLines, message) => {
    expect(() =>
      parsePluginManifest(
        [
          "name: example",
          "display-name: Example",
          "description: Example MCP access",
          ...envLines,
          "mcp:",
          "  url: https://mcp.example.com/mcp",
          "  auth:",
          "    issuer: https://junior.example.com",
          "    key-id: junior-1",
          "    private-key-env: EXAMPLE_MCP_PRIVATE_KEY",
        ].join("\n"),
        "/tmp/example",
      ),
    ).toThrow(message);
  });

  it("parses a pre-registered MCP OAuth client", () => {
    const manifest = parsePluginManifest(
      [
        "name: example",
        "display-name: Example",
        "description: Example MCP access",
        "env-vars:",
        "  EXAMPLE_CLIENT_ID:",
        "  EXAMPLE_CLIENT_SECRET:",
        "mcp:",
        "  url: https://mcp.example.com/mcp",
        "  oauth-client:",
        "    client-id-env: EXAMPLE_CLIENT_ID",
        "    client-secret-env: EXAMPLE_CLIENT_SECRET",
        "    scope: example.readonly",
        "    authorize-params:",
        "      access_type: offline",
      ].join("\n"),
      "/tmp/example",
    );

    expect(manifest.mcp?.oauthClient).toEqual({
      clientIdEnv: "EXAMPLE_CLIENT_ID",
      clientSecretEnv: "EXAMPLE_CLIENT_SECRET",
      scope: "example.readonly",
      authorizeParams: { access_type: "offline" },
    });
  });

  it.each([
    [
      "combined with bot auth",
      [
        "  auth:",
        "    issuer: https://junior.example.com",
        "    key-id: junior-1",
        "    private-key-env: EXAMPLE_CLIENT_SECRET",
      ],
      "Plugin example mcp must not declare both auth and oauth-client",
    ],
    [
      "with its secret exposed to command env",
      ["command-env:", '  EXAMPLE_TOKEN: "${EXAMPLE_CLIENT_SECRET}"'],
      "Plugin example command-env.EXAMPLE_TOKEN references env var EXAMPLE_CLIENT_SECRET, but credential/API header env vars must stay host-only",
    ],
  ])("rejects an MCP OAuth client %s", (_name, extraLines, message) => {
    expect(() =>
      parsePluginManifest(
        [
          "name: example",
          "display-name: Example",
          "description: Example MCP access",
          "env-vars:",
          "  EXAMPLE_CLIENT_ID:",
          "  EXAMPLE_CLIENT_SECRET:",
          "mcp:",
          "  url: https://mcp.example.com/mcp",
          "  oauth-client:",
          "    client-id-env: EXAMPLE_CLIENT_ID",
          "    client-secret-env: EXAMPLE_CLIENT_SECRET",
          ...extraLines,
        ].join("\n"),
        "/tmp/example",
      ),
    ).toThrow(message);
  });

  it("parses the MCP tools that viewer reads may call", () => {
    const manifest = parsePluginManifest(
      [
        "name: example",
        "display-name: Example",
        "description: Example MCP access",
        "mcp:",
        "  url: https://mcp.example.com/mcp",
        "  viewer-tools:",
        "    - fetch",
      ].join("\n"),
      "/tmp/example",
    );
    expect(manifest.mcp?.viewerTools).toEqual(["fetch"]);
  });

  it("rejects a viewer tool that the allow-list does not load", () => {
    expect(() =>
      parsePluginManifest(
        [
          "name: example",
          "display-name: Example",
          "description: Example MCP access",
          "mcp:",
          "  url: https://mcp.example.com/mcp",
          "  allowed-tools:",
          "    - search",
          "  viewer-tools:",
          "    - fetch",
        ].join("\n"),
        "/tmp/example",
      ),
    ).toThrow(
      "Plugin example mcp.viewer-tools must be listed in mcp.allowed-tools or mcp.wrapped-tools: fetch",
    );
  });

  it("parses the MCP tools that skip Guardian review", () => {
    const source = (skipReview: string) =>
      [
        "name: example",
        "display-name: Example",
        "description: Example MCP access",
        "mcp:",
        "  url: https://mcp.example.com/mcp",
        "  allowed-tools:",
        "    - search",
        "    - create",
        "  guardian:",
        "    skipReview:",
        `      - ${skipReview}`,
      ].join("\n");

    expect(
      parsePluginManifest(source("search"), "/tmp/example").mcp?.guardian,
    ).toEqual({ skipReview: ["search"] });
    expect(() => parsePluginManifest(source("delete"), "/tmp/example")).toThrow(
      "Plugin example mcp.guardian.skipReview must be listed in mcp.allowed-tools or mcp.wrapped-tools: delete",
    );
  });

  it("parses accounts with a service account", () => {
    const manifest = parsePluginManifest(
      [
        "name: example",
        "display-name: Example",
        "description: Example MCP access",
        "mcp:",
        "  url: https://mcp.example.com/mcp",
        "  allowed-tools:",
        "    - search",
        "    - create",
        "accounts:",
        "  user-oauth: false",
        "  service-account:",
        "    tools:",
        "      - search",
      ].join("\n"),
      "/tmp/example",
    );
    expect(manifest.accounts).toEqual({
      userOAuth: false,
      serviceAccount: { tools: ["search"] },
    });
  });

  it.each([
    [
      "a tool outside mcp.allowed-tools",
      ["  allowed-tools:", "    - search"],
      ["accounts:", "  service-account:", "    tools:", "      - create"],
      "Plugin example accounts.service-account.tools must be listed in mcp.allowed-tools or mcp.wrapped-tools: create",
    ],
    [
      "bot auth",
      [
        "  allowed-tools:",
        "    - search",
        "  auth:",
        "    issuer: https://junior.example.com",
        "    key-id: junior-1",
        "    private-key-env: EXAMPLE_KEY",
      ],
      ["accounts:", "  service-account:", "    tools:", "      - search"],
      "Plugin example accounts.service-account.tools requires mcp without auth or oauth-client",
    ],
    [
      "a key that no surface enforces",
      ["  allowed-tools:", "    - search"],
      [
        "accounts:",
        "  service-account:",
        "    tools:",
        "      - search",
        "    grants:",
        "      - default",
      ],
      "Plugin example accounts",
    ],
    [
      "operations on an MCP plugin",
      ["  allowed-tools:", "    - search"],
      ["accounts:", "  service-account:", "    operations:", "      - search"],
      "Plugin example accounts.service-account.operations requires oauth with oauth-bearer credentials and no mcp",
    ],
    [
      "user OAuth off and no service account",
      ["  allowed-tools:", "    - search"],
      ["accounts:", "  user-oauth: false"],
      "Plugin example accounts.user-oauth false requires accounts.service-account",
    ],
  ])("rejects accounts with %s", (_name, mcpLines, accountsLines, message) => {
    expect(() =>
      parsePluginManifest(
        [
          "name: example",
          "display-name: Example",
          "description: Example MCP access",
          "env-vars:",
          "  EXAMPLE_KEY:",
          "mcp:",
          "  url: https://mcp.example.com/mcp",
          ...mcpLines,
          ...accountsLines,
        ].join("\n"),
        "/tmp/example",
      ),
    ).toThrow(message);
  });

  it("parses an OAuth plugin service account that lists egress operations", () => {
    const manifest = parsePluginManifest(
      [
        "name: example",
        "display-name: Example",
        "description: Example API access",
        "env-vars:",
        "  EXAMPLE_CLIENT_ID:",
        "  EXAMPLE_CLIENT_SECRET:",
        "credentials:",
        "  type: oauth-bearer",
        "  domains:",
        "    - api.example.com",
        "oauth:",
        "  client-id-env: EXAMPLE_CLIENT_ID",
        "  client-secret-env: EXAMPLE_CLIENT_SECRET",
        "  authorize-endpoint: https://example.com/oauth/authorize",
        "  token-endpoint: https://example.com/oauth/token",
        "accounts:",
        "  user-oauth: false",
        "  service-account:",
        "    operations:",
        "      - example.upload",
      ].join("\n"),
      "/tmp/example",
    );
    expect(manifest.accounts).toEqual({
      userOAuth: false,
      serviceAccount: { operations: ["example.upload"] },
    });
    expect(manifest.credentials).toMatchObject({ type: "oauth-bearer" });
    expect(manifest.credentials).not.toHaveProperty("authTokenEnv");
  });

  it("requires auth-token-env on credentials without OAuth", () => {
    expect(() =>
      parsePluginManifest(
        [
          "name: example",
          "display-name: Example",
          "description: Example API access",
          "credentials:",
          "  type: oauth-bearer",
          "  domains:",
          "    - api.example.com",
        ].join("\n"),
        "/tmp/example",
      ),
    ).toThrow(
      "Plugin example credentials.auth-token-env is required without oauth",
    );
  });

  it("rejects service account operations without top-level OAuth", () => {
    expect(() =>
      parsePluginManifest(
        [
          "name: example",
          "display-name: Example",
          "description: Example API access",
          "env-vars:",
          "  EXAMPLE_TOKEN:",
          "credentials:",
          "  type: oauth-bearer",
          "  domains:",
          "    - api.example.com",
          "  auth-token-env: EXAMPLE_TOKEN",
          "accounts:",
          "  service-account:",
          "    operations:",
          "      - example.upload",
        ].join("\n"),
        "/tmp/example",
      ),
    ).toThrow(
      "Plugin example accounts.service-account.operations requires oauth with oauth-bearer credentials and no mcp",
    );
  });

  it("rejects command env references that reuse MCP header env vars", () => {
    expect(() =>
      parsePluginManifest(
        [
          "name: example",
          "display-name: Example",
          "description: Example MCP access",
          "env-vars:",
          "  EXAMPLE_MCP_KEY:",
          "mcp:",
          "  url: https://mcp.example.com/mcp",
          "  headers:",
          '    X-Api-Key: "${EXAMPLE_MCP_KEY}"',
          "command-env:",
          '  EXAMPLE_TOKEN: "${EXAMPLE_MCP_KEY}"',
        ].join("\n"),
        "/tmp/example",
      ),
    ).toThrow(
      "Plugin example command-env.EXAMPLE_TOKEN references env var EXAMPLE_MCP_KEY, but credential/API header env vars must stay host-only",
    );
  });
});
