import {
  definePluginTool,
  PluginToolInputError,
  type PluginEgress,
} from "@sentry/junior-plugin-api";
import * as z from "zod";
import { isReplyAllowlisted, type XdotcomSettings } from "../settings.js";
import {
  readXSelf,
  X_OPERATIONS,
  xPostUrl,
  xRequest,
  xUserSchema,
} from "../x-api.js";

const POST_ID_RE = /^\d{1,19}$/;
// X Premium accounts may post up to 25,000 characters. X rejects a post
// that is too long for the account.
const MAX_TEXT_LENGTH = 25_000;

const targetPostSchema = z.object({
  data: z.object({ id: z.string(), author_id: z.string() }),
  includes: z.object({ users: z.array(xUserSchema) }),
});

const createdPostSchema = z.object({ data: z.object({ id: z.string() }) });

// An @handle that X links: not part of a word, an email, or another handle.
const MENTION_RE = /(?<![\w@])@(\w{1,15})(?!\w)/g;

/** Handles that the text @mentions and the allowlist does not list. */
function unlistedMentions(settings: XdotcomSettings, text: string): string[] {
  return [...text.matchAll(MENTION_RE)]
    .map((match) => match[1]!)
    .filter((handle) => !isReplyAllowlisted(settings, handle));
}

/** Read the author of the post that a reply targets. */
async function readPostAuthor(
  egress: PluginEgress,
  postId: string,
  signal: AbortSignal | undefined,
): Promise<string> {
  const post = targetPostSchema.parse(
    await xRequest({
      egress,
      operation: X_OPERATIONS.readPost,
      method: "GET",
      path: `/2/tweets/${postId}`,
      query: { expansions: "author_id", "user.fields": "username" },
      signal,
    }),
  );
  const author = post.includes.users.find(
    (user) => user.id === post.data.author_id,
  );
  if (!author) {
    throw new PluginToolInputError(
      `X did not name the author of post ${postId}, so the allowlist cannot allow a reply. Do not reply to this post.`,
      { reason: "reply_not_allowlisted" },
    );
  }
  return author.username;
}

/** Publish a post, or a reply to an allowlisted account, as Junior on X. */
export function xdotcomPostTool(settings: XdotcomSettings) {
  return definePluginTool({
    annotations: {
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
      readOnlyHint: false,
    },
    description:
      "Publish a public post on X as your own X account, or reply to one post. Use it only when a person or the Watch or Automation task asks you to post on X. A reply, or an @mention in the text, works only for accounts on the install's reply allowlist; the tool refuses every other one. X also rejects a reply unless the author @mentions your account or quotes its post. Each call publishes a new post.",
    describeProposal: (input) =>
      input.reply_to_post_id
        ? `Reply on X to post ${input.reply_to_post_id}: ${input.text}`
        : `Post on X: ${input.text}`,
    // Every post on X is public.
    guardian: async (input) => ({
      target: input.reply_to_post_id
        ? `reply to X post ${input.reply_to_post_id}`
        : "new post on the install's X account",
      audience: "world",
    }),
    inputSchema: z
      .object({
        text: z
          .string()
          .trim()
          .min(1)
          .max(MAX_TEXT_LENGTH)
          .describe(
            "Post text. Plain text: X shows Markdown as written. Name X accounts as @handle.",
          ),
        reply_to_post_id: z
          .string()
          .regex(POST_ID_RE)
          .describe(
            "ID of the post to reply to, the number in https://x.com/<handle>/status/<id>. Omit for a new post.",
          )
          .optional(),
      })
      .strict(),
    outputSchema: z.object({
      post_id: z.string(),
      url: z.string(),
      in_reply_to_post_id: z.string().optional(),
      in_reply_to_username: z.string().optional(),
    }),
    async execute(input, options, ctx) {
      const { egress } = ctx;
      const signal = options.signal;
      let replyAuthor: string | undefined;
      if (input.reply_to_post_id) {
        replyAuthor = await readPostAuthor(
          egress,
          input.reply_to_post_id,
          signal,
        );
        if (!isReplyAllowlisted(settings, replyAuthor)) {
          throw new PluginToolInputError(
            `You reply on X only to allowlisted accounts, and @${replyAuthor} is not one. Do not reply to this post.`,
            { reason: "reply_not_allowlisted" },
          );
        }
      }
      const text = await ctx.users.replaceSlackMentions(input.text, "xdotcom");
      // An @mention notifies its account, so it counts as a reply.
      const unlisted = unlistedMentions(settings, text);
      if (unlisted.length) {
        throw new PluginToolInputError(
          `You @mention only allowlisted accounts on X, and ${unlisted.map((handle) => `@${handle}`).join(", ")} ${unlisted.length === 1 ? "is" : "are"} not. Remove the mention.`,
          { reason: "mention_not_allowlisted" },
        );
      }
      const created = createdPostSchema.parse(
        await xRequest({
          egress,
          operation: X_OPERATIONS.post,
          method: "POST",
          path: "/2/tweets",
          body: input.reply_to_post_id
            ? { text, reply: { in_reply_to_tweet_id: input.reply_to_post_id } }
            : { text },
          signal,
        }),
      ).data;
      // The post exists now, so a failed handle lookup must not fail the call.
      const self = await readXSelf(ctx.state, egress, signal).catch(
        () => undefined,
      );
      const result = {
        post_id: created.id,
        url: xPostUrl(self?.username, created.id),
      };
      if (!input.reply_to_post_id) return result;
      return {
        ...result,
        in_reply_to_post_id: input.reply_to_post_id,
        in_reply_to_username: replyAuthor,
      };
    },
  });
}
