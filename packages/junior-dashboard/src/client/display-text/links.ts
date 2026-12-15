import { createContext, useContext } from "react";

import { dashboardInlineLinkClass } from "../styles";

const ANCHOR_CLASS =
  "font-medium text-dashboard-accent-text underline decoration-dashboard-accent/35 underline-offset-2 transition-colors hover:text-dashboard-text hover:decoration-dashboard-text-solid";

const PREVIEW_PERSON_CLASS =
  "text-dashboard-text no-underline underline-offset-2 hover:underline";

const PreviewLinks = createContext(false);

export const PreviewLinksProvider = PreviewLinks.Provider;

export function useAnchorClass(target: "link" | "person" = "link"): string {
  if (!useContext(PreviewLinks)) return ANCHOR_CLASS;
  return target === "person" ? PREVIEW_PERSON_CLASS : dashboardInlineLinkClass;
}

export function safeHref(href: string): string | undefined {
  const trimmed = href.trim();
  const hasControlCharacter = Array.from(trimmed).some((character) => {
    const code = character.charCodeAt(0);
    return code < 32 || code === 127;
  });
  if (!trimmed || hasControlCharacter || /\s/.test(trimmed)) return undefined;
  try {
    const url = new URL(trimmed);
    return url.protocol === "http:" ||
      url.protocol === "https:" ||
      url.protocol === "mailto:"
      ? trimmed
      : undefined;
  } catch {
    return undefined;
  }
}

export const SLACK_LINK_RE = /<((?:https?|mailto):[^\s|<>]+)(?:\|([^<>]*))?>/g;

export function slackLinksToMarkdown(text: string): string {
  return text.replace(SLACK_LINK_RE, (match, url: string, label?: string) =>
    label?.trim() ? `[${label.trim()}](${url})` : match,
  );
}
