import type { InboxItemPayload } from "@sentry/junior/api/schema";
import type { ObjectFacts } from "@sentry/junior-plugin-api";

import type { Thread } from "../types";

export type CodeChangeHead = {
  kind: string;
  state: string;
  reference: string;
  title: CodeChangeTitleParts;
  url: string;
  openLabel: string;
  openText: string;
  onGitHub: boolean;
};

type CodeChangeTitleParts = NonNullable<
  Extract<ObjectFacts, { type: "code_change" }>["titleParts"]
>;

const KEY_NUMBER = /(#\d+)$/;

const STATE_WORDS: Record<string, string> = {
  "Merge conflict": "Conflict",
  "Ready to merge": "Merge",
  "Review requested": "Review",
};

const REFERENCE_TAIL = /\s+\(#\d+\)$/;

function hostName(url: string): string | undefined {
  if (!URL.canParse(url)) return undefined;
  const { hostname } = new URL(url);
  return hostname === "github.com" ? "GitHub" : hostname;
}

function shortRepo(
  url: string,
  conversation: Pick<Thread, "sidebarAnnotations"> | undefined,
  objectKey: string,
): string | undefined {
  const key = conversation
    ? conversation.sidebarAnnotations?.find(
        (annotation) => annotation.url === url,
      )?.key
    : objectKey;
  return key ? /^[\w.-]+\/([\w.-]+)#\d+$/.exec(key)?.[1] : undefined;
}

export function codeChangeAsk(
  item: Pick<InboxItemPayload, "subject">,
): string | undefined {
  return item.subject.ask ?? item.subject.label;
}

export function codeChangeHead(
  item: Pick<InboxItemPayload, "status" | "subject">,
  conversation: Pick<Thread, "sidebarAnnotations"> | undefined,
): CodeChangeHead | undefined {
  const { object, url } = item.subject;
  const kind = codeChangeAsk(item);
  const number = object && KEY_NUMBER.exec(object.key)?.[1];
  if (
    item.status !== "open" ||
    !kind ||
    !url ||
    object?.objectType !== "code_change" ||
    !object.title ||
    !number
  ) {
    return undefined;
  }
  const host = hostName(url);
  if (!host) return undefined;
  const repo = shortRepo(url, conversation, object.key);
  const openText = kind === "Review requested" ? "Review" : "Open";
  return {
    kind,
    onGitHub: host === "GitHub",
    openLabel: `${openText} on ${host}`,
    openText,
    reference: repo ? `${repo}${number}` : number,
    state: STATE_WORDS[kind] ?? kind,
    title: (object.facts?.type === "code_change"
      ? object.facts.titleParts
      : undefined) ?? { text: object.title.replace(REFERENCE_TAIL, "") },
    url,
  };
}
