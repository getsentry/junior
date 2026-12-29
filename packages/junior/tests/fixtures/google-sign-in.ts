import { http, HttpResponse } from "msw";
import type { SignInAuth } from "@/chat/sign-in/auth";
import { mswServer } from "../msw/server";

export const GOOGLE_SIGN_IN_BASE_URL = "https://junior.example.com";
export const GOOGLE_RETRY_URL = `${GOOGLE_SIGN_IN_BASE_URL}/auth/login?next=%2Fconversations`;

export function useGoogleIdToken(idToken: string) {
  mswServer.use(
    http.post("https://oauth2.googleapis.com/token", () =>
      HttpResponse.json({ id_token: idToken }),
    ),
  );
}

type GoogleTestClaims = {
  email: string;
  email_verified?: boolean;
  hd?: string;
  picture?: string;
};

export function googleIdToken(claims: GoogleTestClaims): string {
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

export function useGoogleAccount(claims: GoogleTestClaims) {
  useGoogleIdToken(googleIdToken(claims));
}

function cookieHeader(response: Response): string {
  return response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(";")[0])
    .join("; ");
}

export async function startGoogleSignIn(auth: SignInAuth) {
  const started = await auth.signInWithGoogle(
    new Request(`${GOOGLE_SIGN_IN_BASE_URL}/auth/login`),
    `${GOOGLE_SIGN_IN_BASE_URL}/`,
    GOOGLE_RETRY_URL,
  );
  return { google: new URL(started.headers.get("location")!), started };
}

export async function signInWithGoogle(auth: SignInAuth, otherTab?: Response) {
  const { google, started: thisTab } = await startGoogleSignIn(auth);
  const started = otherTab ?? thisTab;
  const callback = new URL(
    `${GOOGLE_SIGN_IN_BASE_URL}/api/auth/callback/google`,
  );
  callback.searchParams.set("state", google.searchParams.get("state")!);
  callback.searchParams.set("code", "google-code");
  const response = await auth.handler(
    new Request(callback, { headers: { cookie: cookieHeader(started) } }),
  );
  return {
    location: response.headers.get("location") ?? "",
    session: new Request(`${GOOGLE_SIGN_IN_BASE_URL}/`, {
      headers: { cookie: cookieHeader(response) },
    }),
  };
}
