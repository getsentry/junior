import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createSignInAuth } from "@/chat/sign-in/auth";
import { juniorIdentities } from "@/db/schema";
import { useAppContext } from "../fixtures/app-context";
import { patchConfig } from "../fixtures/config";
import {
  GOOGLE_RETRY_URL as RETRY_URL,
  GOOGLE_SIGN_IN_BASE_URL as BASE_URL,
  googleIdToken,
  signInWithGoogle as signIn,
  startGoogleSignIn as startSignIn,
  useGoogleAccount,
  useGoogleIdToken,
} from "../fixtures/google-sign-in";

const testApp = useAppContext();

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

  it("accepts only verified, listed emails on the allowed domains", async () => {
    const auth = createAuth(
      ["example.com"],
      patchConfig(testApp(), {
        trust: {
          ...testApp().config.trust,
          allowedEmails: ["ana@example.com"],
        },
      }),
    );

    for (const claims of [
      { email: "ben@example.com", hd: "example.com" },
      { email: "ana@example.com", hd: "contractor.dev" },
      { email: "ana@example.com", email_verified: false, hd: "example.com" },
    ]) {
      useGoogleAccount(claims);
      expect((await signIn(auth)).location).toBe(
        `${RETRY_URL}&error=unable_to_get_user_info`,
      );
    }

    useGoogleAccount({ email: "ana@example.com", hd: "example.com" });
    expect((await signIn(auth)).location).toBe(`${BASE_URL}/`);
  });
});
