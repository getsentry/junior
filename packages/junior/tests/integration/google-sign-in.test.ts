import { describe, expect, it, onTestFinished, vi } from "vitest";
import { eq } from "drizzle-orm";
import { http, HttpResponse } from "msw";
import { parseCookies, parseSetCookieHeader } from "better-auth/cookies";
import { createSignInAuth } from "@/chat/sign-in/auth";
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

/**
 * Read the session like a browser: send its cookies, then keep the cookies
 * that the response sets.
 */
async function useSession(
  auth: ReturnType<typeof createAuth>,
  request: Request,
) {
  const responseHeaders = new Headers();
  const session = await auth.getSession(request, responseHeaders);
  const jar = parseCookies(request.headers.get("cookie") ?? "");
  const setCookies = responseHeaders.getSetCookie();
  for (const header of setCookies) {
    for (const [name, { value }] of parseSetCookieHeader(header)) {
      jar.set(name, value);
    }
  }
  const cookie = [...jar].map(([name, value]) => `${name}=${value}`).join("; ");
  return {
    refreshed: setCookies.length > 0,
    request: new Request(request.url, { headers: { cookie } }),
    session,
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

    // Only the Google callback is open for sign-in, so a client cannot
    // submit its own token, even with claims on an allowed domain.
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
    expect(direct.status).toBe(404);
    expect(direct.headers.getSetCookie()).toEqual([]);
  });

  it("keeps a session in use for 7 days and ends an idle one after a day", async () => {
    const MINUTE_MS = 60 * 1000;
    const HOUR_MS = 60 * MINUTE_MS;
    vi.useFakeTimers({ toFake: ["Date"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const signedInAtMs = Date.UTC(2026, 0, 5, 9);
    vi.setSystemTime(signedInAtMs);
    const auth = createAuth(["example.org"]);
    useGoogleAccount({ email: "person@example.org", hd: "example.org" });
    const signedIn = (await signIn(auth)).session;

    // A request rolls the session at most once an hour.
    vi.setSystemTime(signedInAtMs + HOUR_MS / 2);
    let used = await useSession(auth, signedIn);
    expect(used.session).not.toBeNull();
    expect(used.refreshed).toBe(false);

    // A visit after the first hour restarts the day without use, so a visit
    // at 17:00 keeps the session for the next morning.
    vi.setSystemTime(signedInAtMs + 8 * HOUR_MS);
    used = await useSession(auth, used.request);
    expect(used.refreshed).toBe(true);
    vi.setSystemTime(signedInAtMs + 25 * HOUR_MS);
    used = await useSession(auth, used.request);
    expect(used.session).not.toBeNull();

    // Daily use keeps the session until 7 days after sign-in.
    for (let day = 2; day < 7; day += 1) {
      vi.setSystemTime(signedInAtMs + day * 23 * HOUR_MS);
      used = await useSession(auth, used.request);
      expect(used.session).not.toBeNull();
      expect(used.refreshed).toBe(true);
    }

    // The cookie from sign-in went a day without use, so its session ended,
    // also on the instance that keeps that session in memory. Better Auth's
    // session route, which reads that store, is not served.
    expect((await useSession(auth, signedIn)).session).toBeNull();
    const sessionRoute = await auth.handler(
      new Request(`${BASE_URL}/api/auth/get-session`, {
        headers: signedIn.headers,
      }),
    );
    expect(sessionRoute.status).toBe(404);
    expect(sessionRoute.headers.getSetCookie()).toEqual([]);

    vi.setSystemTime(signedInAtMs + 7 * 24 * HOUR_MS + MINUTE_MS);
    expect((await useSession(auth, used.request)).session).toBeNull();
  });
});
