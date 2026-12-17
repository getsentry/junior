import type { AppContext } from "@/app/context-types";
import {
  identityDispatchOptionsSchema,
  type IdentityDispatchOptions,
  type IdentityDispatchResult,
} from "@sentry/junior-plugin-api";
import { createAndEnqueueThread, webActorFromUser } from "@/threads/web-input";
import { findTrustedUser } from "@/chat/identities/trust";
import { logInfo } from "@/chat/logging";
import type { ThreadWorkQueue } from "@/chat/task-execution/queue";

export type IdentityDispatcher = (
  plugin: string,
  options: IdentityDispatchOptions,
) => Promise<IdentityDispatchResult>;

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
    conversationWorkQueue: () => ThreadWorkQueue;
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
        ? { provider: plugin, subjectId: request.subjectId }
        : { verifiedEmail: request.verifiedEmail },
    );
    if (trust.status === "untrusted") return notLinked(plugin, trust.reason);

    const accepted = await createAndEnqueueThread(
      app,
      {
        actor: webActorFromUser(trust.user),
        idempotencyKey: `${plugin}:${request.idempotencyKey}`,
        message: request.input,
        visibility: "public",
      },
      { queue: args.conversationWorkQueue() },
    );
    const { threadId } = accepted;
    return {
      threadId,
      status: accepted.status === "duplicate" ? "already_exists" : "created",
    };
  };
}
