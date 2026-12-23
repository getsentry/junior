import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import type { PluginsContext } from "@/chat/plugins/context";
import type { ThreadStore } from "@/threads/store";
import { hasInput } from "@/core/turn/inbox";
import { createEngineContext } from "@/turn-steps/engine-context";
import {
  appendCoreInboundMessage,
  appendExclusiveCoreInboundMessage,
} from "@/turn-steps/ingress";
import type {
  AppendInboundMessageResult,
  InboundMessage,
} from "@/turn-steps/inbound-message";

type IngressApp = Pick<BaseContext, "config" | "queue" | "sql" | "state"> &
  Pick<ThreadsContext, "stores"> &
  Pick<PluginsContext, "plugins">;

export async function isInboundMessageSaved(
  app: Pick<BaseContext, "config" | "queue" | "sql" | "state"> &
    Pick<ThreadsContext, "stores">,
  args: {
    threadId: string;
    inboundMessageId: string;
  },
): Promise<boolean> {
  return await hasInput(createEngineContext(app), {
    threadId: args.threadId,
    idempotencyKey: args.inboundMessageId,
  });
}

export async function appendAndEnqueueInboundMessage(
  app: IngressApp,
  args: {
    message: InboundMessage;
    threadStore?: ThreadStore | undefined;
  },
): Promise<AppendInboundMessageResult> {
  return await appendCoreInboundMessage(app, args.message, {
    threadStore: args.threadStore ?? app.stores.threads,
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
