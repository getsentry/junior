import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import type { PluginsContext } from "@/chat/plugins/context";
import type { SlackWorkspaceContext } from "@/chat/slack-workspace";
import type { IdentityDispatcher } from "@/chat/plugin-hooks/routes";
import { identityDispatchOptionsSchema } from "@sentry/junior-plugin-api";
import { webActorFromUser } from "@/chat/actor";
import { createAndEnqueueThread } from "@/threads/actions/web-input";
import { findTrustedUser } from "@/chat/identities/trust";
import { logInfo } from "@/chat/logging";

export function createIdentityDispatcher(
  app: Pick<BaseContext, "config" | "queue" | "sql" | "state"> &
    Pick<ThreadsContext, "stores"> &
    Pick<PluginsContext, "plugins"> &
    SlackWorkspaceContext,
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
      {},
    );
    const { threadId } = accepted;
    return {
      threadId,
      status: accepted.status === "duplicate" ? "already_exists" : "created",
    };
  };
}
