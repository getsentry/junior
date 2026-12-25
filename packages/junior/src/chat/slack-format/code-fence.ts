export interface CodeFence {
  marker: string;
  opener: string;
}

export function fenceAfterLine(
  open: CodeFence | undefined,
  line: string,
): CodeFence | undefined {
  const opener = line.trim();
  const marker = /^(?:`{3,}(?=[^`]*$)|~{3,})/.exec(opener)?.[0];
  if (!marker) return open;
  if (!open) return { marker, opener };
  return marker === opener && marker.startsWith(open.marker) ? undefined : open;
}
