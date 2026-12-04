import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  getGatewayApiKey,
  resolveGatewayCredential,
} from "@/chat/pi/gateway-auth";
import { VERCEL_DEPLOYMENT_OIDC_TOKEN } from "../../msw/handlers/workload-identity";

// `@vercel/oidc` reads the token from `VERCEL_OIDC_TOKEN` outside a request.
// With no token, its refresh finds no linked project and fails.
beforeEach(() => {
  vi.stubEnv("VERCEL_OIDC_TOKEN", "");
});

describe("resolveGatewayCredential", () => {
  it("prefers runtime OIDC over an explicit API key", async () => {
    vi.stubEnv("VERCEL_OIDC_TOKEN", `  ${VERCEL_DEPLOYMENT_OIDC_TOKEN}  `);

    await expect(resolveGatewayCredential("api-key")).resolves.toEqual({
      mode: "oidc",
      token: VERCEL_DEPLOYMENT_OIDC_TOKEN,
    });
  });

  it("falls back to the configured API key when OIDC is unavailable", async () => {
    await expect(resolveGatewayCredential("  api-key  ")).resolves.toEqual({
      mode: "api_key",
      token: "api-key",
    });
  });

  it("returns a placeholder so auth fails on the server side", async () => {
    await expect(resolveGatewayCredential(undefined)).resolves.toEqual({
      mode: "none",
      token: "unauthenticated",
    });
  });

  it("ignores blank OIDC tokens and continues to the API key", async () => {
    vi.stubEnv("VERCEL_OIDC_TOKEN", "   ");

    await expect(resolveGatewayCredential("api-key")).resolves.toEqual({
      mode: "api_key",
      token: "api-key",
    });
  });
});

describe("getGatewayApiKey", () => {
  it("returns the resolved bearer token", async () => {
    vi.stubEnv("VERCEL_OIDC_TOKEN", VERCEL_DEPLOYMENT_OIDC_TOKEN);

    await expect(getGatewayApiKey(undefined)).resolves.toBe(
      VERCEL_DEPLOYMENT_OIDC_TOKEN,
    );
  });

  it("returns the placeholder token when no credential is available", async () => {
    await expect(getGatewayApiKey(undefined)).resolves.toBe("unauthenticated");
  });
});
