import type { MentionablePerson } from "@sentry/junior/api/schema";
import { composerTokenFinder } from "./composerTypeaheadToken";

export const mentionTokenAt = composerTokenFinder(
  String.raw`(?<![\p{L}\p{N}_@])@`,
  String.raw`[\p{L}\p{N}._-]`,
  "u",
);

export function mentionText(slackUserId: string): string {
  return `<@${slackUserId}>`;
}

export function mentionName(
  person: Partial<MentionablePerson> & { slackUserId: string },
): string {
  return person.fullName ?? person.slackUserId;
}
