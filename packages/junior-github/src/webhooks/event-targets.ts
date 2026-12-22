import type { EventAuthor, EventInput } from "@sentry/junior-plugin-api";
import * as z from "zod";
import { gitHubRepositoryResource } from "../events/repository.js";
import { isBotLogin, mentionsBotLogin, splitCommentText } from "./ownership.js";

export const gitHubSenderSchema = z.object({
  id: z.number(),
  login: z.string().min(1),
  type: z.string().optional(),
});

export interface GitHubAuthorOptions {
  botEmail?: string | undefined;
  trustedAuthors?: readonly string[] | undefined;
}

export function gitHubEventAuthor(
  input: {
    login: string | null | undefined;
    sender: z.output<typeof gitHubSenderSchema> | undefined;
    text?: string | null;
  },
  options: GitHubAuthorOptions,
): {
  author?: EventAuthor;
  data: {
    mentionsBot?: boolean;
    senderId?: number | undefined;
    senderLogin?: string | undefined;
  };
  isSelf: boolean;
  untrustedText?: string;
} {
  const handle = input.login?.trim();
  const { sender } = input;
  const data = {
    ...(input.text !== undefined && options.botEmail
      ? { mentionsBot: mentionsBotLogin(input.text ?? "", options.botEmail) }
      : undefined),
    senderId: sender?.id,
    senderLogin: sender?.login,
  };
  if (!handle) {
    return {
      data,
      isSelf: false,
      ...(input.text ? { untrustedText: input.text } : undefined),
    };
  }
  const lower = handle.toLowerCase();
  const text = splitCommentText(input.text);
  const isSender = sender?.login?.toLowerCase() === lower;
  return {
    author: {
      handle,
      ...(isSender ? { subjectId: String(sender.id) } : undefined),
      ...((isSender && sender.type === "Bot") || /\[bot\]$/i.test(handle)
        ? { bot: true }
        : undefined),
      ...(options.trustedAuthors?.some(
        (login) => login.trim().toLowerCase() === lower,
      )
        ? { trusted: true }
        : undefined),
      ...(text.own ? { text: text.own } : undefined),
    },
    data,
    isSelf: isBotLogin(handle, options.botEmail),
    ...(text.other ? { untrustedText: text.other } : undefined),
  };
}

export const gitHubOpenerSchema = z.object({
  id: z.number().optional(),
  login: z.string().nullish(),
  type: z.string().optional(),
});

export function gitHubOpenedBy(
  opener: z.output<typeof gitHubOpenerSchema> | null | undefined,
  options: GitHubAuthorOptions,
): { openedBy?: EventAuthor } {
  const login = nonBlank(opener?.login);
  if (!login) return { openedBy: { handle: "ghost" } };
  const { author, isSelf } = gitHubEventAuthor(
    {
      login,
      sender:
        opener?.id === undefined
          ? undefined
          : { id: opener.id, login, type: opener.type },
    },
    options,
  );
  return author && !isSelf ? { openedBy: author } : {};
}

export function nonBlank(value: string | null | undefined): string | undefined {
  return value?.trim() || undefined;
}

export function titleAndBodyText(item: {
  body?: string | null | undefined;
  title?: string | undefined;
}): string | undefined {
  const parts = [
    item.title ? `Title: ${item.title}` : undefined,
    nonBlank(item.body),
  ].filter((part): part is string => part !== undefined);
  return parts.length > 0 ? parts.join("\n\n") : undefined;
}

export function providerTime(
  value: string | null | undefined,
): number | undefined {
  if (!value) return undefined;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

export function definedValues(
  data: Record<string, unknown>,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(data).filter(([, value]) => value !== undefined),
  );
}

export function gitHubEventKey(deliveryId: string, eventType: string): string {
  return `github:${deliveryId}:${eventType}`;
}

export function pullRequestTargets(
  event: EventInput,
  repo: string,
): EventInput[] {
  const { terminal: _terminal, ...repositoryEvent } = event;
  return [
    event,
    {
      ...repositoryEvent,
      identifier: gitHubRepositoryResource({ repo }).identifier,
    },
  ];
}
