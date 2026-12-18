import type { AppContext } from "@/app/context-types";
import type { ThreadStore } from "@/threads/store";
import { hasInput } from "@/core/turn/inbox";
// oxlint-disable-next-line import/no-cycle -- An existing cycle. The module structure plan removes it.
import { createEngineContext } from "@/turn-steps/engine-context";
import { compat__isMessageHandled } from "@/turn-steps/compat__provider-default-messages";
import {
  appendCoreInboundMessage,
  appendExclusiveCoreInboundMessage,
  // oxlint-disable-next-line import/no-cycle -- An existing cycle. The module structure plan removes it.
} from "@/turn-steps/ingress";
import type {
  AppendInboundMessageResult,
  InboundMessage,
} from "@/turn-steps/inbound-message";

type IngressApp = Pick<
  AppContext,
  "config" | "plugins" | "queue" | "slackUsers" | "sql" | "state" | "stores"
>;

export async function isInboundMessageSaved(
  app: Pick<AppContext, "config" | "queue" | "sql" | "state" | "stores">,
  args: {
    threadId: string;
    inboundMessageId: string;
    messageId: string;
  },
): Promise<boolean> {
  return (
    (await hasInput(createEngineContext(app), {
      threadId: args.threadId,
      idempotencyKey: args.inboundMessageId,
    })) || (await compat__isMessageHandled(app, args.threadId, args.messageId))
  );
}

export async function appendAndEnqueueInboundMessage(
  app: IngressApp,
  args: {
    message: InboundMessage;
    threadStore?: ThreadStore | undefined;
    slackBotUserId?: string | undefined;
    slackReceipt?: true;
  },
): Promise<AppendInboundMessageResult> {
  return await appendCoreInboundMessage(app, args.message, {
    threadStore: args.threadStore ?? app.stores.threads,
    slackBotUserId: args.slackBotUserId,
    ...(args.slackReceipt ? { slackReceipt: true } : undefined),
  });
}

export async function appendAndEnqueueExclusiveInboundMessage(
  app: IngressApp,
  args: {
    message: InboundMessage;
    threadStore?: ThreadStore | undefined;
  },
): Promise<AppendInboundMessageResult | { status: "active" }> {
  return await appendExclusiveCoreInboundMessage(app, args.message, {
    threadStore: args.threadStore ?? app.stores.threads,
  });
}
