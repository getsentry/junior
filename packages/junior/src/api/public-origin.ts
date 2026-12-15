export const LOOPBACK_HOSTNAMES: readonly string[] = [
  "localhost",
  "127.0.0.1",
  "[::1]",
];

export function resolvePublicOrigin(
  request: Request,
  configured?: string,
): URL | undefined {
  const value = configured?.trim();
  let origin: string;
  if (value) {
    origin =
      value.startsWith("https://") || value.startsWith("http://")
        ? value
        : `https://${value}`;
  } else {
    const requestURL = new URL(request.url);
    if (!LOOPBACK_HOSTNAMES.includes(requestURL.hostname)) return undefined;
    origin = requestURL.origin;
  }
  const url = new URL(origin);
  url.pathname = "/";
  url.search = "";
  url.hash = "";
  return url;
}
