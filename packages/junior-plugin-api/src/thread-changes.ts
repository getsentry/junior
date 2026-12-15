import type { PluginInboxItemSubject } from "./inbox-items";

export const MAX_CONVERSATION_CHANGES = 100;

export interface ThreadInboxItemChange {
  close: {
    subject: PluginInboxItemSubject;
    reason: string;
    status: "done" | "dismissed";
  };
  threadId: string;
}

export interface ThreadChangeBatch {
  inboxItems?: ThreadInboxItemChange[];
}

export interface PluginThreadChanges {
  apply(batch: ThreadChangeBatch): Promise<void>;
}
