import type { AppContext } from "@/app/context-types";
import {
  identityDispatchOptionsSchema,
  type IdentityDispatchOptions,
  type IdentityDispatchResult,
} from "@sentry/junior-plugin-api";
import {
  createAndEnqueueConversation,
  webActorFromUser,
} from "@/chat/conversations/web-input";
import { findTrustedUser } from "@/chat/identities/trust";
import { logInfo } from "@/chat/logging";
import type { ConversationWorkQueue } from "@/chat/task-execution/queue";

/** Start a public Conversation for one person on behalf of one plugin. */
export type IdentityDispatcher = (
  plugin: string,
  options: IdentityDispatchOptions,
) => Promise<IdentityDispatchResult>;

/**
 * Build the one entry point that starts work for a person whom a plugin
 * names, from a webhook route or a heartbeat.
 *
 * The person must be a Trusted author with a User (`findTrustedUser`): a
 * `subjectId` of the calling plugin's provider that the OAuth account-linking
 * flow linked, or a `verifiedEmail` that is the User's primary email. Without
 * a Slack bot, nothing matches.
 *
 * On a match, the input is that person's first Message in a new public
 * Conversation, as if they sent it from the dashboard. The Conversation has no
 * Slack Destination.
 */
export function createIdentityDispatcher(
  app: Pick<
    AppContext,
    | "config"
    | "plugins"
    | "queue"
    | "slackBotTeamIds"
    | "slackUsers"
    | "sql"
    | "state"
    | "stores"
  >,
  args: {
    conversationWorkQueue: () => ConversationWorkQueue;
  },
): IdentityDispatcher {
  const notLinked = (plugin: string, reason: string) => {
    logInfo("dispatch.identity.not_linked", {
      "app.plugin.name": plugin,
      "app.dispatch.identity.reason": reason,
    });
    return { status: "not_linked" } as const;
  };

  return async (plugin, options) => {
    const request = identityDispatchOptionsSchema.parse(options);
    const trust = await findTrustedUser(
      app,
      "subjectId" in request
        ? // A plugin can name only an account of its own provider.
          { provider: plugin, subjectId: request.subjectId }
        : { verifiedEmail: request.verifiedEmail },
    );
    if (trust.status === "untrusted") return notLinked(plugin, trust.reason);

    const accepted = await createAndEnqueueConversation(
      app,
      {
        actor: webActorFromUser(trust.user),
        // Two plugins can send the same key for different work.
        idempotencyKey: `${plugin}:${request.idempotencyKey}`,
        message: request.input,
        visibility: "public",
      },
      { queue: args.conversationWorkQueue() },
    );
    return {
      conversationId: accepted.conversationId,
      status: accepted.status === "duplicate" ? "already_exists" : "created",
    };
  };
}
