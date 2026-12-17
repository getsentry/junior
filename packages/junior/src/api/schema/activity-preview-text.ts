export const ACTIVITY_PREVIEW_MAX_LENGTH = 400;

const CUT_TOKEN_RE = /<(?:[@#!][^<>]*|[a-z]+:[^\s<>|]*(?:\|[^<>]*)?|[a-z]*)$/i;

export function activityPreviewText(text: string): string {
  if (text.length <= ACTIVITY_PREVIEW_MAX_LENGTH) return text;
  let cut = text.slice(0, ACTIVITY_PREVIEW_MAX_LENGTH - 1);
  const space = cut.search(/\s\S*$/);
  if (space > 0 && /\S/.test(text[cut.length]!)) cut = cut.slice(0, space);
  const last = cut.charCodeAt(cut.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) cut = cut.slice(0, -1);
  return `${cut.replace(CUT_TOKEN_RE, "").trimEnd()}…`;
}
