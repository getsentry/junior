/**
 * The Conversation that wrote each Junior pull request comment or review.
 * GitHub does not keep it, so the comment tools save it when they post, and
 * the reaction feedback reads it when the pull request closes.
 */
import type { PluginLogger, PluginState } from "@sentry/junior-plugin-api";

/** How long state about a Junior comment lasts: until most PRs close. */
export const COMMENT_STATE_TTL_MS = 90 * 24 * 60 * 60 * 1000;

/**
 * `comment_kind` of the feedback tool: a conversation comment, an inline
 * review comment, or a review body. GitHub numbers each kind on its own.
 */
export type GitHubCommentKind = "conversation" | "review" | "review_body";

/** One comment or review, by its GitHub database id. */
export interface GitHubCommentRef {
  id: number;
  kind: GitHubCommentKind;
}

function conversationKey(comment: GitHubCommentRef): string {
  return `pull-request-comment-conversation:${comment.kind}:${comment.id}`;
}

/**
 * Save the Conversation that posted a comment. The comment is already on
 * GitHub, so a failed save only warns.
 */
export async function saveGitHubCommentConversation(
  ctx: {
    conversationId?: string | undefined;
    log: Pick<PluginLogger, "warn">;
    state: PluginState;
  },
  comment: GitHubCommentRef,
): Promise<void> {
  if (!ctx.conversationId) return;
  try {
    await ctx.state.set(
      conversationKey(comment),
      ctx.conversationId,
      COMMENT_STATE_TTL_MS,
    );
  } catch (error) {
    ctx.log.warn("GitHub comment Conversation save failed", {
      errorType: error instanceof Error ? error.name : "UnknownError",
    });
  }
}

/** Read the Conversation of the first of `comments` that has one saved. */
export async function readGitHubCommentConversation(
  state: PluginState,
  comments: readonly GitHubCommentRef[],
): Promise<string | undefined> {
  for (const comment of comments) {
    // oxlint-disable-next-line no-await-in-loop -- The next key is only a fallback.
    const saved = await state.get(conversationKey(comment));
    if (typeof saved === "string") return saved;
  }
  return undefined;
}
