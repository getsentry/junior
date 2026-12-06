import { exportJWK, generateKeyPair, SignJWT, type JWTPayload } from "jose";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";
import { verifyVercelSandboxOidcToken } from "@/chat/sandbox/egress/oidc";
import { mswServer } from "../../msw/server";

const { privateKey, publicKey } = await generateKeyPair("RS256");
const publicJwk = { ...(await exportJWK(publicKey)), kid: "sandbox-key" };

/** Sign a sandbox token that `issuer` vouches for. */
async function signSandboxToken(
  issuer: string,
  claims: JWTPayload = {},
): Promise<string> {
  return await new SignJWT({ sandbox_id: "junior-sbx", ...claims })
    .setProtectedHeader({ alg: "RS256", kid: "sandbox-key" })
    .setIssuer(issuer)
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(privateKey);
}

/**
 * Serve the OIDC discovery document of `issuer`, which names `jwksUri`, and
 * the issuer's JWKS. Returns how often each one was read.
 */
function serveIssuer(issuer: string, jwksUri = `${issuer}/jwks`) {
  const reads = { discovery: 0, jwks: 0 };
  mswServer.use(
    http.get(`${issuer}/.well-known/openid-configuration`, () => {
      reads.discovery += 1;
      return HttpResponse.json({ jwks_uri: jwksUri });
    }),
    http.get(`${issuer}/jwks`, () => {
      reads.jwks += 1;
      return HttpResponse.json({ keys: [publicJwk] });
    }),
  );
  return reads;
}

describe("sandbox egress OIDC verification", () => {
  it("caches Vercel OIDC discovery metadata by issuer", async () => {
    const issuer = "https://oidc.vercel.com/cache-test";
    const reads = serveIssuer(issuer);

    await verifyVercelSandboxOidcToken(await signSandboxToken(issuer));
    await verifyVercelSandboxOidcToken(await signSandboxToken(issuer));

    expect(reads).toEqual({ discovery: 1, jwks: 1 });
  });

  it("does not follow a redirect of the discovery document", async () => {
    const issuer = "https://oidc.vercel.com/redirect-test";
    // A redirect target that would verify the token if fetch followed it.
    const target = "https://oidc.vercel.com/redirect-target";
    const targetReads = serveIssuer(target);
    mswServer.use(
      http.get(`${issuer}/.well-known/openid-configuration`, () =>
        HttpResponse.redirect(`${target}/.well-known/openid-configuration`),
      ),
    );

    await expect(
      verifyVercelSandboxOidcToken(await signSandboxToken(issuer)),
    ).rejects.toThrow("Failed to fetch");
    expect(targetReads.discovery).toBe(0);
  });

  it("verifies sandbox tokens without assuming the deployment OIDC audience", async () => {
    const issuer = "https://oidc.vercel.com/acme";
    serveIssuer(issuer);
    const claims = {
      aud: "sandbox-proxy-audience",
      owner_id: "different-team",
      project_id: "different-project",
    };

    await expect(
      verifyVercelSandboxOidcToken(await signSandboxToken(issuer, claims)),
    ).resolves.toMatchObject({
      ...claims,
      iss: issuer,
      sandbox_id: "junior-sbx",
    });
  });

  it("rejects non-HTTPS Vercel OIDC JWKS metadata", async () => {
    const issuer = "https://oidc.vercel.com/bad-jwks";
    const reads = serveIssuer(issuer, "http://oidc.vercel.com/bad-jwks/jwks");

    await expect(
      verifyVercelSandboxOidcToken(await signSandboxToken(issuer)),
    ).rejects.toThrow("jwks_uri");

    expect(reads.jwks).toBe(0);
  });
});
