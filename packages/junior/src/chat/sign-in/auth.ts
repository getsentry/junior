import type { AppContext } from "@/app/context-types";
import { createAuthMiddleware } from "better-auth/api";
import { getSessionCookie } from "better-auth/cookies";
import { betterAuth } from "better-auth/minimal";
import type { GoogleProfile } from "better-auth/social-providers";
import { decodeJwt } from "jose";
import * as z from "zod";
import { parseAvatarUrl } from "@/chat/identities/avatar";
import {
  GOOGLE_IDENTITY_PROVIDER,
  normalizeIdentityEmail,
} from "@/chat/identities/identity";
import { recordGoogleSignIn } from "@/chat/identities/sql";
import { getActiveSpan, getRootSpan } from "@/chat/sentry";
import { isAllowedDomain, isInAllowedGroups } from "@/chat/identities/trust";
import { parseEnvList } from "@/config/env-list";

const DEFAULT_AUTH_PATH = "/api/auth";
const DEFAULT_SESSION_MAX_AGE_SECONDS = 60 * 60 * 8;

function setRequestSpanAttribute(key: string, value: number | string): void {
  const span = getActiveSpan();
  if (span) getRootSpan(span).setAttribute(key, value);
}

const googleClaimsSchema = z.object({
  sub: z.string().min(1),
  email: z.string().optional(),
  email_verified: z.boolean().optional(),
  hd: z.string().optional(),
  name: z.string().optional(),
  picture: z.string().optional(),
});

function readGoogleClaims(idToken: string): GoogleProfile | undefined {
  let payload: GoogleProfile;
  try {
    payload = decodeJwt<GoogleProfile>(idToken);
  } catch {
    return undefined;
  }
  const parsed = googleClaimsSchema.safeParse(payload);
  return parsed.success ? payload : undefined;
}

export interface SignInSession {
  user: { email: string; emailVerified: boolean; name?: string };
}

export interface SignInAuth {
  handler(request: Request): Promise<Response>;
  getSession(request: Request): Promise<SignInSession | null>;
  signInWithGoogle(
    request: Request,
    callbackURL: string,
    errorCallbackURL?: string,
  ): Promise<Response>;
}

export interface SignInAuthConfig {
  agentName: string;
  allowedDomains: string[];
  authPath: string;
  baseURL: string;
  googleClientId?: string;
  googleClientSecret?: string;
  secret?: string;
  sessionMaxAgeSeconds: number;
  trustedOrigins: string[];
}

export interface SignInAuthOptions {
  authPath?: string;
  baseURL?: string;
  sessionMaxAgeSeconds?: number;
  trustedOrigins?: string[];
}

function trimSlashes(value: string, leading: boolean): string {
  let start = 0;
  let end = value.length;
  while (leading && start < end && value[start] === "/") start += 1;
  while (end > start && value[end - 1] === "/") end -= 1;
  return value.slice(start, end);
}

function withHttps(host: string): string {
  return host.startsWith("https://") || host.startsWith("http://")
    ? host
    : `https://${host}`;
}

export function resolveSignInAuthConfig(
  app: Pick<AppContext, "config">,
  agentName: string,
  allowedDomains: string[],
  options: SignInAuthOptions = {},
): SignInAuthConfig {
  const authPath = `/${trimSlashes(options.authPath?.trim() || DEFAULT_AUTH_PATH, true)}`;
  const baseURL = trimSlashes(
    withHttps(
      options.baseURL?.trim() ||
        app.config.deployment.baseUrl ||
        "http://localhost:3000",
    ),
    false,
  );
  return {
    agentName,
    allowedDomains,
    authPath,
    baseURL,
    sessionMaxAgeSeconds:
      options.sessionMaxAgeSeconds ?? DEFAULT_SESSION_MAX_AGE_SECONDS,
    trustedOrigins:
      options.trustedOrigins ??
      parseEnvList(
        "JUNIOR_DASHBOARD_TRUSTED_ORIGINS",
        app.config.signIn.trustedOrigins,
      ) ??
      [],
  };
}

function required(value: string | undefined, name: string): string {
  if (!value?.trim()) {
    throw new Error(`${name} is required for sign-in`);
  }
  return value.trim();
}

function createBetterAuth(
  app: Pick<AppContext, "config" | "sql" | "state">,
  config: SignInAuthConfig,
) {
  const secret = required(
    config.secret ?? app.config.signIn.secret,
    "JUNIOR_SECRET or BETTER_AUTH_SECRET",
  );
  const { sessionMaxAgeSeconds } = config;
  const { allowedDomains } = config;
  const hostedDomain =
    allowedDomains.length === 0
      ? undefined
      : allowedDomains.length === 1
        ? allowedDomains[0]
        : "*";
  return betterAuth({
    appName: config.agentName,
    baseURL: config.baseURL,
    basePath: config.authPath,
    secret,
    trustedOrigins: config.trustedOrigins,
    socialProviders: {
      google: {
        clientId: required(
          config.googleClientId ?? app.config.signIn.googleClientId,
          "GOOGLE_CLIENT_ID",
        ),
        clientSecret: required(
          config.googleClientSecret ?? app.config.signIn.googleClientSecret,
          "GOOGLE_CLIENT_SECRET",
        ),
        hd: hostedDomain,
        prompt: "select_account",
        disableIdTokenSignIn: true,
        overrideUserInfoOnSignIn: true,
        async getUserInfo(token) {
          if (!token.idToken) return null;
          const claims = readGoogleClaims(token.idToken);
          if (!claims) return null;
          if (
            !isAllowedDomain(claims.hd, {
              allowedDomains,
              ifNoDomains: "allow",
            })
          ) {
            return null;
          }
          if (
            !(await isInAllowedGroups(
              app,
              claims.email_verified ? claims.email : undefined,
            ))
          ) {
            return null;
          }
          return {
            user: {
              email: claims.email,
              emailVerified: claims.email_verified,
              image: claims.picture ?? null,
              name: claims.name,
            },
            data: claims,
          };
        },
      },
    },
    account: {
      storeStateStrategy: "cookie",
      storeAccountCookie: false,
      updateAccountOnSignIn: false,
    },
    session: {
      expiresIn: sessionMaxAgeSeconds,
      disableSessionRefresh: true,
      cookieCache: {
        enabled: true,
        strategy: "jwe",
        maxAge: sessionMaxAgeSeconds,
        refreshCache: false,
      },
    },
    hooks: {
      after: createAuthMiddleware(async (ctx) => {
        const created = ctx.context.newSession;
        if (!created || !ctx.path.startsWith("/callback/")) return;
        const email = normalizeIdentityEmail(created.user.email);
        if (!created.user.emailVerified || !email) return;
        const accounts = await ctx.context.internalAdapter.findAccounts(
          created.user.id,
        );
        const google = accounts.find(
          (account) => account.providerId === "google",
        );
        if (!google) {
          throw new Error("Google sign-in has no Google account");
        }
        const nowMs = Date.now();
        const previousSignedInAtMs = await recordGoogleSignIn(
          app,
          app.sql,
          {
            email,
            subject: google.accountId,
            displayName: created.user.name || undefined,
            avatarUrl: parseAvatarUrl(
              created.user.image,
              GOOGLE_IDENTITY_PROVIDER,
            ),
          },
          nowMs,
        );
        if (previousSignedInAtMs !== undefined) {
          setRequestSpanAttribute(
            "app.sign_in.previous_age_s",
            Math.round((nowMs - previousSignedInAtMs) / 1000),
          );
        }
      }),
    },
  });
}

export function createSignInAuth(
  app: Pick<AppContext, "config" | "sql" | "state">,
  config: SignInAuthConfig,
): SignInAuth {
  let auth: ReturnType<typeof createBetterAuth> | undefined;
  const getAuth = () => (auth ??= createBetterAuth(app, config));
  return {
    handler(request) {
      return getAuth().handler(request);
    },
    async getSession(request) {
      const session = await getAuth().api.getSession({
        headers: request.headers,
      });
      if (!session) return null;
      const { email, emailVerified, name } = session.user;
      return { user: { email, emailVerified, name } };
    },
    async signInWithGoogle(request, callbackURL, errorCallbackURL) {
      setRequestSpanAttribute(
        "app.sign_in.session_cookie",
        getSessionCookie(request) ? "present" : "missing",
      );
      const result = await getAuth().api.signInSocial({
        body: { provider: "google", callbackURL, errorCallbackURL },
        headers: request.headers,
        returnHeaders: true,
      });
      if (!("url" in result.response) || !result.response.url) {
        throw new Error("Google sign-in did not return a redirect URL");
      }
      result.headers.set("location", result.response.url);
      return new Response(null, { status: 302, headers: result.headers });
    },
  };
}
