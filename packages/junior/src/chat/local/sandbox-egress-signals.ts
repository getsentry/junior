import { sandboxEgressSignalsResponseSchema } from "@/chat/sandbox/egress/schemas";
import type {
  SandboxEgressSignalTransport,
  SandboxEgressSignalWindow,
} from "@/chat/sandbox/egress/signals";

const SANDBOX_EGRESS_SIGNALS_PATH = "/api/internal/sandbox-egress/signals";
const LOCAL_DEV_SERVER_TIMEOUT_MS = 1_000;

function signalRequest(
  baseUrl: string,
  credentialToken: string,
  window: SandboxEgressSignalWindow,
): { headers: HeadersInit; url: string } {
  const url = new URL(`${baseUrl}${SANDBOX_EGRESS_SIGNALS_PATH}`);
  url.searchParams.set("started_at_ms", String(window.startedAtMs));
  url.searchParams.set("ended_at_ms", String(window.endedAtMs));
  return {
    headers: {
      "x-junior-sandbox-egress-token": credentialToken,
    },
    url: url.toString(),
  };
}

async function requestLocalDevServer(
  request: ReturnType<typeof signalRequest>,
): Promise<Response | undefined> {
  try {
    return await fetch(request.url, {
      headers: request.headers,
      signal: AbortSignal.timeout(LOCAL_DEV_SERVER_TIMEOUT_MS),
    });
  } catch {
    // Ordinary sandbox commands do not require the dev server. The next
    // command probes again, so a later OAuth signal still uses its owner.
    return undefined;
  }
}

/** Create authenticated sandbox egress signal transport to the loopback dev server. */
export function createLocalSandboxEgressSignalTransport(
  baseUrl: string,
): SandboxEgressSignalTransport {
  return {
    read: async (credentialToken, window) => {
      const request = signalRequest(baseUrl, credentialToken, window);
      const response = await requestLocalDevServer(request);
      if (!response) {
        return {};
      }
      if (!response.ok) {
        throw new Error(
          `Could not read dev-server sandbox egress signals: HTTP ${response.status}`,
        );
      }
      const value = sandboxEgressSignalsResponseSchema.safeParse(
        await response.json(),
      );
      if (!value.success) {
        throw new Error("Dev-server sandbox egress signals were invalid");
      }
      const authRequired = value.data.auth_required;
      const permissionDenied = value.data.permission_denied;
      return {
        ...(authRequired ? { authRequired } : undefined),
        ...(permissionDenied ? { permissionDenied } : undefined),
      };
    },
  };
}
