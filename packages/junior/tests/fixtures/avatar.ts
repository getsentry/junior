import { expect } from "vitest";

export function avatarPath(identityId: string) {
  return expect.stringMatching(
    new RegExp(
      `^/api/people/avatars/${encodeURIComponent(identityId)}\\?v=[0-9a-f]{16}$`,
    ),
  );
}
