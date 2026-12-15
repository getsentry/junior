import type { ZodType } from "zod";
import { recordDashboardServerBuild } from "./dashboard-version";
import { readResponseJson } from "./sentry";

declare global {
  interface Window {
    __JUNIOR_DASHBOARD_EARLY_RESPONSE__?: {
      path: string;
      response: Promise<Response>;
    };
  }
}

function takeEarlyResponse(path: string): Promise<Response> | undefined {
  if (typeof window === "undefined") return undefined;
  const early = window.__JUNIOR_DASHBOARD_EARLY_RESPONSE__;
  if (early?.path !== path) return undefined;
  delete window.__JUNIOR_DASHBOARD_EARLY_RESPONSE__;
  return early.response.then((response) => {
    recordDashboardServerBuild(response);
    return response;
  });
}

export class DashboardApiError extends Error {
  readonly status: number;
  readonly fields?: Record<string, string[]> | undefined;
  readonly code?: string | undefined;
  readonly apiError?: string;

  constructor(
    path: string,
    status: number,
    apiError?: string,
    detail?: {
      fields?: Record<string, string[]> | undefined;
      code?: string | undefined;
    },
  ) {
    super(`${path} returned ${status}`);
    this.status = status;
    this.fields = detail?.fields;
    this.code = detail?.code;
    if (apiError?.trim()) this.apiError = apiError.trim();
  }
}

async function throwDashboardApiError(
  path: string,
  response: Response,
): Promise<never> {
  let apiError: string | undefined;
  let fields: Record<string, string[]> | undefined;
  let code: string | undefined;
  try {
    const body = (await response.json()) as {
      error?: unknown;
      code?: unknown;
      fields?: unknown;
    };
    if (typeof body.error === "string") apiError = body.error;
    if (typeof body.code === "string") code = body.code;
    if (body.fields && typeof body.fields === "object") {
      fields = Object.fromEntries(
        Object.entries(body.fields).filter(
          (entry): entry is [string, string[]] =>
            Array.isArray(entry[1]) &&
            entry[1].every((value) => typeof value === "string"),
        ),
      );
    }
  } catch {}
  throw new DashboardApiError(path, response.status, apiError, {
    fields,
    code,
  });
}

function restartDashboardSignIn(): void {
  if (typeof window === "undefined") {
    return;
  }

  const basePath = window.__JUNIOR_DASHBOARD_BASE_PATH__ ?? "/";
  const loginPath = basePath === "/" ? "/auth/login" : `${basePath}/auth/login`;
  if (window.location.pathname !== loginPath) {
    const returnPath = `${window.location.pathname}${
      window.location.search || ""
    }`;
    const loginParams = new URLSearchParams();
    if (returnPath !== "/") {
      loginParams.set("next", returnPath);
    }
    const loginSearch = loginParams.toString();
    window.location.assign(
      loginSearch ? `${loginPath}?${loginSearch}` : loginPath,
    );
  }
}

export async function patch<T>(
  schema: ZodType<T>,
  path: string,
  body: unknown,
): Promise<T> {
  const response = await fetchDashboard(path, {
    body: JSON.stringify(body),
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
    method: "PATCH",
  });
  if (response.status === 401) restartDashboardSignIn();
  if (!response.ok) await throwDashboardApiError(path, response);
  return readResponseJson(response, schema);
}

export async function post<T>(
  schema: ZodType<T>,
  path: string,
  body: unknown,
): Promise<T> {
  const response = await fetchDashboard(path, {
    body: JSON.stringify(body),
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
    method: "POST",
  });
  if (response.status === 401) restartDashboardSignIn();
  if (!response.ok) await throwDashboardApiError(path, response);
  return readResponseJson(response, schema);
}

export async function put<T>(
  schema: ZodType<T>,
  path: string,
  body: unknown,
): Promise<T> {
  const response = await fetchDashboard(path, {
    body: JSON.stringify(body),
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
    method: "PUT",
  });
  if (response.status === 401) restartDashboardSignIn();
  if (!response.ok) await throwDashboardApiError(path, response);
  return readResponseJson(response, schema);
}

export async function deleteDashboardResource(
  path: string,
  body?: unknown,
): Promise<void> {
  const response = await fetchDashboard(path, {
    ...(body === undefined
      ? undefined
      : {
          body: JSON.stringify(body),
          headers: { "content-type": "application/json" },
        }),
    credentials: "same-origin",
    method: "DELETE",
  });
  if (response.status === 401) restartDashboardSignIn();
  if (!response.ok) await throwDashboardApiError(path, response);
}

export async function del<T>(
  schema: ZodType<T>,
  path: string,
  body: unknown = {},
): Promise<T> {
  const response = await fetchDashboard(path, {
    body: JSON.stringify(body),
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
    method: "DELETE",
  });
  if (response.status === 401) restartDashboardSignIn();
  if (!response.ok) await throwDashboardApiError(path, response);
  return readResponseJson(response, schema);
}

async function fetchDashboard(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  const response = await fetch(input, init);
  recordDashboardServerBuild(response);
  return response;
}

export async function checkDashboardDownload(path: string): Promise<void> {
  const head = await fetchDashboard(path, {
    credentials: "same-origin",
    method: "HEAD",
  });
  if (head.status === 401) restartDashboardSignIn();
  if (head.ok) return;
  const response = await fetchDashboard(path, { credentials: "same-origin" });
  if (response.ok) {
    await response.body?.cancel();
    return;
  }
  await throwDashboardApiError(path, response);
}

export async function readDashboardBytes(
  path: string,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  const response = await fetchDashboard(path, {
    credentials: "same-origin",
    headers: { range: `bytes=0-${maxBytes - 1}` },
    ...(signal ? { signal } : undefined),
  });
  if (response.status === 401) restartDashboardSignIn();
  if (!response.ok) await throwDashboardApiError(path, response);
  return new Uint8Array(await response.arrayBuffer()).subarray(0, maxBytes);
}

export async function fetchDashboardJson<T>(
  schema: ZodType<T>,
  path: string,
  signal?: AbortSignal,
): Promise<T> {
  const response = await readDashboardResponse(path, signal);
  return readResponseJson(response, schema);
}

export async function readDashboardResponse(
  path: string,
  signal?: AbortSignal,
  validator?: Record<string, string>,
): Promise<Response> {
  const early = validator ? undefined : takeEarlyResponse(path);
  const response = await (early ??
    fetchDashboard(path, {
      credentials: "same-origin",
      ...(signal ? { signal } : undefined),
      ...(validator
        ? { cache: "no-store" as const, headers: validator }
        : undefined),
    }));
  if (response.status === 401) restartDashboardSignIn();
  if (!response.ok && !(validator && response.status === 304)) {
    await throwDashboardApiError(path, response);
  }
  return response;
}
