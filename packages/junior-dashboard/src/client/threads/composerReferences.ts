import { codeChangeStateSchema } from "@sentry/junior-plugin-api";
import * as z from "zod";

import { composerTokenFinder } from "./composerTypeaheadToken";
import { THREAD_PATH } from "./threadRoutes";
import { STATUS_INDICATOR_STATES } from "./StatusIndicator";

export const composerReferenceSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.enum(["conversation", "task"]),
      url: z.string().min(1),
      title: z.string().min(1),
      state: z.enum(STATUS_INDICATOR_STATES).optional().catch(undefined),
    })
    .strict(),
  z
    .object({
      kind: z.literal("code_change"),
      url: z.string().min(1),
      repository: z.string().min(1),
      number: z.number().int(),
      state: codeChangeStateSchema.optional(),
      draft: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("channel"),
      channelId: z.string().min(1),
      name: z.string().min(1),
    })
    .strict(),
  z
    .object({
      kind: z.literal("memory"),
      url: z.string().min(1),
      title: z.string().min(1),
    })
    .strict(),
  z.object({ kind: z.literal("file"), name: z.string().min(1) }).strict(),
]);

export type ComposerReference = z.output<typeof composerReferenceSchema>;

export const hashTokenAt = composerTokenFinder(
  String.raw`(?<![\p{L}\p{N}_#/&])#`,
  String.raw`[\p{L}\p{N}._/-]`,
  "u",
);

export function referenceText(reference: ComposerReference): string {
  switch (reference.kind) {
    case "conversation":
    case "task":
    case "memory":
      return `<${reference.url}|${reference.title}>`;
    case "code_change":
      return `<${reference.url}|${codeChangeLabel(reference)}>`;
    case "channel":
      return `<#${reference.channelId}|${reference.name}>`;
    case "file":
      return reference.name;
  }
}

export function codeChangeLabel(change: {
  number: number;
  repository: string;
}): string {
  return `${change.repository}#${change.number}`;
}

export function linkLabel(title: string): string {
  return title.replace(/[<>\s]+/g, " ").trim();
}

export type ComposerTextPart =
  | { text: string }
  | { slackUserId: string }
  | { reference: ComposerReference };

const TOKEN =
  /<@([A-Z0-9]+)>|<#(C[A-Z0-9]+)\|([^<>|]+)>|<(https?:\/\/[^\s|<>]+)\|([^<>]+)>/g;
const PULL_REQUEST_PATH = /^\/([^/]+\/[^/]+)\/pull\/(\d+)$/;
const MEMORY_PATH = /^\/memories\/[^/]+$/;

export function splitComposerText(
  text: string,
  origin: string,
): ComposerTextPart[] {
  const parts: ComposerTextPart[] = [];
  let cursor = 0;
  for (const match of text.matchAll(TOKEN)) {
    const [token, slackUserId, channelId, name, url, label] = match;
    const part: ComposerTextPart | undefined = slackUserId
      ? { slackUserId }
      : channelId && name
        ? { reference: { kind: "channel", channelId, name } }
        : linkReference(url!, label!, origin);
    if (!part) continue;
    if (match.index > cursor) {
      parts.push({ text: text.slice(cursor, match.index) });
    }
    parts.push(part);
    cursor = match.index + token.length;
  }
  if (cursor < text.length) parts.push({ text: text.slice(cursor) });
  return parts;
}

function linkReference(
  url: string,
  label: string,
  origin: string,
): { reference: ComposerReference } | undefined {
  if (!URL.canParse(url)) return undefined;
  const parsed = new URL(url);
  if (parsed.search || parsed.hash) return undefined;
  if (parsed.origin === origin && THREAD_PATH.test(parsed.pathname)) {
    return { reference: { kind: "conversation", url, title: label } };
  }
  if (parsed.origin === origin && MEMORY_PATH.test(parsed.pathname)) {
    return { reference: { kind: "memory", url, title: label } };
  }
  const pull =
    parsed.origin === "https://github.com"
      ? PULL_REQUEST_PATH.exec(parsed.pathname)
      : undefined;
  if (!pull) return undefined;
  const change = { repository: pull[1]!, number: Number(pull[2]) };
  if (label !== codeChangeLabel(change)) return undefined;
  return { reference: { kind: "code_change", url, ...change } };
}
