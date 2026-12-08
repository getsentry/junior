/**
 * Host calls to the X API as Junior's own X account, which an Admin connects
 * as the plugin's OAuth service account. X accepts writes and mention reads
 * only with user context. Junior adds the token on the host to the
 * operations below, so plugin code and the model never hold it.
 */
import type { PluginEgress } from "@sentry/junior-plugin-api";
import * as z from "zod";

const API = "https://api.x.com";

/** One egress operation per host call. The service account serves these. */
export const X_OPERATIONS = {
  post: "xdotcom.post",
  readPost: "xdotcom.read_post",
  readSelf: "xdotcom.read_self",
  readMentions: "xdotcom.read_mentions",
} as const;
type Operation = (typeof X_OPERATIONS)[keyof typeof X_OPERATIONS];

/** Env var of the OAuth client ID. Without it, the account features are off. */
export const X_CLIENT_ID_ENV = "X_CLIENT_ID";

/** Whether this install set up Junior's X account. */
export function hasXAccountClient(): boolean {
  return Boolean(process.env[X_CLIENT_ID_ENV]?.trim());
}

const problemSchema = z
  .object({
    title: z.string(),
    detail: z.string(),
    errors: z.array(z.object({ message: z.string() }).partial()),
  })
  .partial();

/** A failed X API call. `status` is the HTTP status. */
export class XApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "XApiError";
    this.status = status;
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** Call the X API as Junior's X account and return the parsed JSON body. */
export async function xRequest(input: {
  egress: PluginEgress;
  operation: Operation;
  method: "GET" | "POST";
  path: string;
  query?: Record<string, string | undefined>;
  body?: unknown;
  signal?: AbortSignal | undefined;
}): Promise<unknown> {
  const url = new URL(input.path, API);
  for (const [name, value] of Object.entries(input.query ?? {})) {
    if (value !== undefined) url.searchParams.set(name, value);
  }
  const init: RequestInit = { method: input.method };
  if (input.body !== undefined) {
    init.body = JSON.stringify(input.body);
    init.headers = { "content-type": "application/json" };
  }
  if (input.signal) init.signal = input.signal;
  const response = await input.egress.fetch({
    operation: input.operation,
    provider: "xdotcom",
    request: new Request(url, init),
  });
  const text = await response.text();
  if (!response.ok) {
    const problem = problemSchema.safeParse(parseJson(text)).data;
    const detail =
      problem?.detail ??
      problem?.errors?.[0]?.message ??
      problem?.title ??
      (text.slice(0, 300) || response.statusText);
    throw new XApiError(
      response.status,
      `X API ${input.method} ${url.pathname} failed with ${response.status}: ${detail}`,
    );
  }
  return text ? JSON.parse(text) : undefined;
}

export const xUserSchema = z.object({
  id: z.string().min(1),
  username: z.string().min(1),
});

export type XUser = z.output<typeof xUserSchema>;

const STATE_SELF = "self";
// X never changes an account id, but the handle can change.
const SELF_TTL_MS = 24 * 60 * 60_000;

/** Read Junior's own X account, cached for a day. */
export async function readXSelf(
  state: {
    get<T>(key: string): Promise<T | undefined>;
    set(key: string, value: unknown, ttlMs?: number): Promise<void>;
  },
  egress: PluginEgress,
  signal?: AbortSignal,
): Promise<XUser> {
  const cached = xUserSchema.safeParse(await state.get(STATE_SELF));
  if (cached.success) return cached.data;
  const self = z.object({ data: xUserSchema }).parse(
    await xRequest({
      egress,
      operation: X_OPERATIONS.readSelf,
      method: "GET",
      path: "/2/users/me",
      signal,
    }),
  ).data;
  await state.set(STATE_SELF, self, SELF_TTL_MS);
  return self;
}

/** Web link of one post. X redirects `i` to the author's handle. */
export function xPostUrl(username: string | undefined, postId: string): string {
  return `https://x.com/${username ?? "i"}/status/${postId}`;
}
