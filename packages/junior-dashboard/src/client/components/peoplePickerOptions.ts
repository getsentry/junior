import type { UserSearchResult } from "@sentry/junior/api/schema";

export function pickerName(user: UserSearchResult): string {
  return user.fullName ?? user.slackUserName ?? user.email;
}

export function movePickerActive(
  options: readonly UserSearchResult[],
  active: number,
  step: 1 | -1,
): number {
  const count = options.length;
  let index = active < 0 ? (step === 1 ? -1 : count) : active;
  for (let tries = 0; tries < count; tries++) {
    index = (index + step + count) % count;
    if (!options[index]!.isMember) return index;
  }
  return -1;
}
