/**
 * Each Conversation pushes to branches under its own prefix, so code can
 * tell whose work a branch is from its name alone (`own-branches` in
 * `design/guardian.md`).
 */
import { createHash } from "node:crypto";

/** Sandbox env var that holds the Conversation's branch prefix. */
export const GITHUB_BRANCH_PREFIX_ENV = "GITHUB_BRANCH_PREFIX";

const PREFIXED_REF = /^refs\/heads\/jr\/([0-9a-f]{10})\//;

/** The id in a Conversation's branch prefix. */
export function branchPrefixId(threadId: string): string {
  return createHash("sha256").update(threadId).digest("hex").slice(0, 10);
}

/** The branch prefix of one Conversation, such as `jr/0a1b2c3d4e/`. */
export function branchPrefix(threadId: string): string {
  return `jr/${branchPrefixId(threadId)}/`;
}

/** The prefix id of a ref under a Conversation's prefix, or undefined. */
export function refBranchPrefixId(ref: string): string | undefined {
  // GitHub compares branch names without case.
  return PREFIXED_REF.exec(ref.toLowerCase())?.[1];
}
