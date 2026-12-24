import { isHoldingAutomatedInput } from "@/threads/stop-state";
import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import type { PluginsContext } from "@/chat/plugins/context";
import type { ThreadStore } from "@/threads/store";
import { hasInput } from "@/core/turn/inbox";
import {
  appendCoreInboundMessage,
  appendExclusiveCoreInboundMessage,
} from "@/turn-inputs/ingress";
import type {
  AppendInboundMessageResult,
  InboundMessage,
} from "@/turn-inputs/inbound-message";

type IngressApp = Pick<BaseContext, "config" | "queue" | "sql" | "state"> &
  Pick<ThreadsContext, "stores"> &
  Pick<PluginsContext, "plugins">;

export async function isInboundMessageSaved(
  app: Pick<BaseContext, "sql">,
  args: {
    threadId: string;
    inboundMessageId: string;
  },
): Promise<boolean> {
  return await hasInput(
    { executor: app.sql },
    {
      threadId: args.threadId,
      idempotencyKey: args.inboundMessageId,
    },
  );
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

export async function enqueueAutomatedInput(
  app: IngressApp,
  args: Parameters<typeof appendAndEnqueueInboundMessage>[1],
): Promise<AppendInboundMessageResult | { status: "held" }> {
  if (args.message.source !== "event") {
    throw new Error("Automated input must be an Event");
  }
  const result = await appendAndEnqueueInboundMessage(app, args);
  return result.status === "appended" &&
    (await isHoldingAutomatedInput(app, args.message.threadId))
    ? { status: "held" }
    : result;
}
