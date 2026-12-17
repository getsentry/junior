import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { http, HttpResponse } from "msw";
import { createSignInAuth } from "@/chat/sign-in/auth";
import { juniorIdentities } from "@/db/schema";
import { replaceDirectoryGroupMembers } from "@/directory-groups/sql";
import { mswServer } from "../msw/server";
import { useAppContext } from "../fixtures/app-context";
import { patchConfig } from "../fixtures/config";

const testApp = useAppContext();

const BASE_URL = "https://junior.example.com";
const RETRY_URL = `${BASE_URL}/auth/login?next=%2Fconversations`;

function createAuth(allowedDomains: string[], app = testApp()) {
  return createSignInAuth(app, {
    agentName: "junior",
    allowedDomains,
    authPath: "/api/auth",
    baseURL: BASE_URL,
    googleClientId: "google-client",
    googleClientSecret: "google-secret",
    secret: "0123456789abcdef0123456789abcdef",
    sessionMaxAgeSeconds: 8 * 60 * 60,
    trustedOrigins: [],
  });
}

function useGoogleIdToken(idToken: string) {
  mswServer.use(
    http.post("https://oauth2.googleapis.com/token", () =>
      HttpResponse.json({ id_token: idToken }),
    ),
  );
}

type GoogleTestClaims = { email: string; hd?: string; picture?: string };

function googleIdToken(claims: GoogleTestClaims): string {
  const payload = Buffer.from(
    JSON.stringify({
      aud: "google-client",
      email_verified: true,
      iss: "https://accounts.google.com",
      sub: `google-${claims.email}`,
      ...claims,
    }),
  ).toString("base64url");
  return `e30.${payload}.sig`;
}

function useGoogleAccount(claims: GoogleTestClaims) {
  useGoogleIdToken(googleIdToken(claims));
}

function cookieHeader(response: Response): string {
  return response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(";")[0])
    .join("; ");
}

async function startSignIn(auth: ReturnType<typeof createAuth>) {
  const started = await auth.signInWithGoogle(
    new Request(`${BASE_URL}/auth/login`),
    `${BASE_URL}/`,
    RETRY_URL,
  );
  return { google: new URL(started.headers.get("location")!), started };
}

async function signIn(
  auth: ReturnType<typeof createAuth>,
  otherTab?: Response,
) {
  const { google, started: thisTab } = await startSignIn(auth);
  const started = otherTab ?? thisTab;
  const callback = new URL(`${BASE_URL}/api/auth/callback/google`);
  callback.searchParams.set("state", google.searchParams.get("state")!);
  callback.searchParams.set("code", "google-code");
  const response = await auth.handler(
    new Request(callback, { headers: { cookie: cookieHeader(started) } }),
  );
  return {
    location: response.headers.get("location") ?? "",
    session: new Request(`${BASE_URL}/`, {
      headers: { cookie: cookieHeader(response) },
    }),
  };
}

describe("Google sign-in", () => {
  it("accepts only Google Workspace accounts on the allowed domains", async () => {
    expect(
      (await startSignIn(createAuth(["example.com"]))).google.searchParams.get(
        "hd",
      ),
    ).toBe("example.com");
    const auth = createAuth(["example.com", "example.org"]);
    expect((await startSignIn(auth)).google.searchParams.get("hd")).toBe("*");

    for (const claims of [
      { email: "person@example.com" },
      { email: "person@example.com", hd: "contractor.dev" },
    ]) {
      useGoogleAccount(claims);
      const rejected = await signIn(auth);
      expect(rejected.location).toBe(
        `${RETRY_URL}&error=unable_to_get_user_info`,
      );
      expect(await auth.getSession(rejected.session)).toBeNull();
    }

    useGoogleIdToken("not-a-jwt");
    const malformed = await signIn(auth);
    expect(malformed.location).toContain("error=unable_to_get_user_info");

    const picture = "https://lh3.googleusercontent.com/a/person=s96-c";
    useGoogleAccount({
      email: "person@example.org",
      hd: "example.org",
      picture,
    });
    const accepted = await signIn(auth);
    expect(accepted.location).toBe(`${BASE_URL}/`);
    expect(await auth.getSession(accepted.session)).toMatchObject({
      user: { email: "person@example.org", emailVerified: true },
    });

    const { started: secondTab } = await startSignIn(auth);
    const staleTab = await signIn(auth, secondTab);
    expect(staleTab.location).toContain(`${RETRY_URL}&error=`);

    const savedPhoto = async () =>
      await testApp()
        .sql.db()
        .select({ avatarUrl: juniorIdentities.avatarUrl })
        .from(juniorIdentities)
        .where(
          eq(juniorIdentities.providerSubjectId, "google-person@example.org"),
        );
    expect(await savedPhoto()).toEqual([{ avatarUrl: picture }]);
    const newPicture = "https://lh3.googleusercontent.com/a/new=s96-c";
    useGoogleAccount({
      email: "person@example.org",
      hd: "example.org",
      picture: newPicture,
    });
    await signIn(auth);
    expect(await savedPhoto()).toEqual([{ avatarUrl: newPicture }]);
    useGoogleAccount({ email: "person@example.org", hd: "example.org" });
    await signIn(auth);
    expect(await savedPhoto()).toEqual([{ avatarUrl: null }]);

    const direct = await auth.handler(
      new Request(`${BASE_URL}/api/auth/sign-in/social`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          provider: "google",
          idToken: {
            token: googleIdToken({
              email: "person@example.org",
              hd: "example.org",
            }),
          },
        }),
      }),
    );
    expect(await direct.json()).toMatchObject({
      code: "ID_TOKEN_NOT_SUPPORTED",
    });
    expect(direct.headers.getSetCookie()).toEqual([]);
  });

  it("accepts only members of a freshly synced allowed group", async () => {
    const group = "team-security@example.com";
    const app = patchConfig(testApp(), {
      trust: { ...testApp().config.trust, allowedGroups: [group] },
    });
    const auth = createAuth(["example.com"], app);
    const account = { email: "person@example.com", hd: "example.com" };

    useGoogleAccount(account);
    const unsynced = await signIn(auth);
    expect(unsynced.location).toBe(
      `${RETRY_URL}&error=unable_to_get_user_info`,
    );

    await replaceDirectoryGroupMembers(app.sql, {
      group,
      memberEmails: ["other@example.com"],
      nowMs: Date.now(),
      syncedBy: "google-groups",
    });
    useGoogleAccount(account);
    const outside = await signIn(auth);
    expect(outside.location).toBe(`${RETRY_URL}&error=unable_to_get_user_info`);

    await replaceDirectoryGroupMembers(app.sql, {
      group,
      memberEmails: ["person@example.com"],
      nowMs: Date.now(),
      syncedBy: "google-groups",
    });
    useGoogleAccount(account);
    const member = await signIn(auth);
    expect(member.location).toBe(`${BASE_URL}/`);
  });
});
