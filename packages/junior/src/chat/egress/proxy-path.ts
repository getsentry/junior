export const SANDBOX_EGRESS_PROXY_PATH = "/api/internal/sandbox-egress";

const PROXY_PATH_PREFIX = `${SANDBOX_EGRESS_PROXY_PATH}/`;
const SIGNALS_SEGMENT = "signals";

export function redactSandboxEgressProxyPath(value: string): string {
  const index = value.indexOf(PROXY_PATH_PREFIX);
  if (index === -1) {
    return value;
  }
  const rest = value.slice(index + PROXY_PATH_PREFIX.length);
  if (rest.split(/[/?#]/, 1)[0] === SIGNALS_SEGMENT) {
    return value;
  }
  return `${value.slice(0, index)}${PROXY_PATH_PREFIX}<token>`;
}

export function sandboxEgressRoutingAttributes(
  request: Request,
  upstreamUrl?: URL,
): Record<string, unknown> {
  const proxyUrl = new URL(request.url);
  const attributes: Record<string, unknown> = {
    "app.sandbox.egress.proxy_path": redactSandboxEgressProxyPath(
      proxyUrl.pathname,
    ),
  };
  if (upstreamUrl) {
    attributes["app.sandbox.egress.upstream_path"] = upstreamUrl.pathname;
    const gitService = upstreamUrl.searchParams.get("service");
    if (
      upstreamUrl.hostname.toLowerCase() === "github.com" &&
      (gitService === "git-upload-pack" || gitService === "git-receive-pack")
    ) {
      attributes["app.sandbox.egress.git_service"] = gitService;
    }
  }
  return attributes;
}
