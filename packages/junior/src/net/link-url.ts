export function safeLinkUrl(
  url: string | null | undefined,
): string | undefined {
  if (!url || !URL.canParse(url)) return undefined;
  const href = new URL(url);
  return href.protocol === "https:" || href.protocol === "http:"
    ? href.href
    : undefined;
}
