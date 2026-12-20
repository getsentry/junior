import type { AppContext } from "@/app/context-types";
import type { SandboxEgressHttpInterceptor } from "@/chat/sandbox/egress/proxy";
import {
  isVercelSandboxEgressRequest,
  proxyVercelSandboxEgressRequest,
} from "@/chat/sandbox/egress/vercel";
import type { SandboxEgressTracePropagationConfig } from "@/chat/sandbox/egress/tracing";
import type { JWTPayload } from "jose";

export interface SandboxEgressProxyOptions {
  interceptHttp?: SandboxEgressHttpInterceptor;
  tracePropagation?: SandboxEgressTracePropagationConfig;
  verifyOidc?: (token: string) => Promise<JWTPayload>;
}

export async function ALL(
  app: Pick<AppContext, "catalog" | "config" | "plugins" | "sql" | "state">,
  request: Request,
  options: SandboxEgressProxyOptions = {},
): Promise<Response> {
  return await proxyVercelSandboxEgressRequest(app, request, {
    interceptHttp: options.interceptHttp,
    tracePropagation: options.tracePropagation,
    verifyOidc: options.verifyOidc,
  });
}

export function isSandboxEgressRequest(request: Request): boolean {
  return isVercelSandboxEgressRequest(request);
}
