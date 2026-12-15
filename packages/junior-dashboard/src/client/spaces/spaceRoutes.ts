export function spacePath(spaceId: string): string {
  return `/spaces/${encodeURIComponent(spaceId)}`;
}

export function isSpacePath(pathname: string): boolean {
  return spaceIdFromPath(pathname) !== undefined;
}

export function spaceIdFromPath(pathname: string): string | undefined {
  const match = pathname.match(/^\/spaces\/([^/]+)$/);
  if (!match?.[1]) return undefined;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return undefined;
  }
}
