import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { http, HttpResponse } from "msw";
import { createSignInAuth } from "@/chat/sign-in/auth";
import { createSignInSession } from "@/chat/sign-in/sessions";
import { juniorIdentities } from "@/db/schema";
import { mswServer } from "../msw/server";
import { useAppContext } from "../fixtures/app-context";

const testApp = useAppContext();

const BASE_URL = "https://junior.example.com";
const RETRY_URL = `${BASE_URL}/auth/login?next=%2Fconversations`;

function createAuth(allowedDomains: string[]) {
  return createSignInAuth(testApp(), {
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

// Fake Google: the token endpoint returns this ID token.
function useGoogleIdToken(idToken: string) {
  mswServer.use(
    http.post("https://oauth2.googleapis.com/token", () =>
      HttpResponse.json({ id_token: idToken }),
    ),
  );
}

// Unsigned Google ID token with these claims.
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

/**
 * Start a Google sign-in and come back with a code, like a browser. Pass the
 * cookies of another started sign-in to act like a second tab.
 */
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
    // One domain limits the account chooser to it. More domains limit it to
    // Workspace accounts.
    expect(
      (await startSignIn(createAuth(["example.com"]))).google.searchParams.get(
        "hd",
      ),
    ).toBe("example.com");
    const auth = createAuth(["example.com", "example.org"]);
    expect((await startSignIn(auth)).google.searchParams.get("hd")).toBe("*");

    // `hd` decides, not the email: a personal Google account can use any
    // email address, and only Workspace accounts have `hd`.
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

    // A malformed ID token is a normal sign-in error, not a server error.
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

    // A second tab replaces the state cookie, so the first tab's callback
    // fails. Better Auth then uses the retry URL in the cookie, not `/`.
    const { started: secondTab } = await startSignIn(auth);
    const staleTab = await signIn(auth, secondTab);
    expect(staleTab.location).toContain(`${RETRY_URL}&error=`);

    // Each sign-in saves the current Google photo on the Google identity.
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

    // Direct ID-token sign-in is off, so a client cannot submit its own
    // token, even with claims on an allowed domain.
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

  it("stores each sign-in so sign-out ends it on the server", async () => {
    const auth = createAuth(["example.org"]);
    useGoogleAccount({ email: "person@example.org", hd: "example.org" });
    const { session } = await signIn(auth);
    const cookie = session.headers.get("cookie") ?? "";
    // Only the stored session's cookie stays. Better Auth's own is cleared.
    expect(cookie).toMatch(/__Host-junior_session=jr_ses_/);
    expect(cookie).not.toMatch(/better-auth\.session_(token|data)=[^;]/);
    expect(await auth.getSession(session)).toMatchObject({
      credential: "cookie",
      user: { email: "person@example.org", emailVerified: true },
    });

    // A web session works only as a cookie.
    const token = /__Host-junior_session=([^;]+)/.exec(cookie)?.[1] ?? "";
    const bearer = new Request(`${BASE_URL}/api/me`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(await auth.getSession(bearer)).toBeNull();

    const signedOut = await auth.handler(
      new Request(`${BASE_URL}/api/auth/sign-out`, {
        method: "POST",
        headers: { cookie, origin: BASE_URL },
      }),
    );
    expect(signedOut.status).toBe(200);
    // A browser drops a `__Host-` clear that is not Secure.
    expect(signedOut.headers.getSetCookie()).toContainEqual(
      expect.stringMatching(/^__Host-junior_session=;.*Secure/),
    );
    expect(await auth.getSession(session)).toBeNull();
  });

  it("accepts an app session only as a bearer token", async () => {
    const auth = createAuth(["example.org"]);
    const app = await createSignInSession(testApp(), {
      client: "ios",
      email: "person@example.org",
      lifetimeMs: 60 * 60 * 1000,
    });
    expect(
      await auth.getSession(
        new Request(`${BASE_URL}/api/me`, {
          headers: { authorization: `Bearer ${app.token}` },
        }),
      ),
    ).toMatchObject({
      credential: "bearer",
      user: { email: "person@example.org" },
    });
    // A stolen app token sent as the cookie must not pass as a browser
    // session, which can manage personal tokens.
    expect(
      await auth.getSession(
        new Request(`${BASE_URL}/api/personal-tokens`, {
          method: "POST",
          headers: {
            cookie: `__Host-junior_session=${app.token}`,
            origin: BASE_URL,
          },
        }),
      ),
    ).toBeNull();
  });
});
