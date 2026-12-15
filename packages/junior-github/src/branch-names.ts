/**
 * Each Conversation names its branches `jr/<topic>-<id>` with its own id, so
 * code can tell whose work a branch is from its name alone. Egress refuses
 * a new branch without the id (`receive-pack-policy.ts`).
 */
import { createHash } from "node:crypto";

/** Sandbox env var that holds `-<id>` of the Conversation's branches. */
export const GITHUB_BRANCH_SUFFIX_ENV = "GITHUB_BRANCH_SUFFIX";

const OWNED_REF = /^refs\/heads\/jr\/.+-([0-9a-f]{6})$/;

/** The id that ends the branch names of one Conversation. */
export function branchId(threadId: string): string {
  return createHash("sha256").update(threadId).digest("hex").slice(0, 6);
}

/** The end of each branch name of one Conversation, such as `-0a1b2c`. */
export function branchSuffix(threadId: string): string {
  return `-${branchId(threadId)}`;
}

/** The Conversation id that ends a `jr/` branch ref, or undefined. */
export function refBranchId(ref: string): string | undefined {
  // GitHub compares branch names without case.
  return OWNED_REF.exec(ref.toLowerCase())?.[1];
}
