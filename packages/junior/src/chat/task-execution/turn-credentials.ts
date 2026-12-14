import type { AppContext } from "@/app/context-types";
import { isDeepStrictEqual } from "node:util";
import type { CredentialSubject } from "@/chat/credentials/context";
import { verifyTimerWatchCredentialSubject } from "@/chat/credentials/subject";
import { readThreadLineage } from "@/threads/lineage";
import type { MailboxTurnInput } from "@/chat/task-execution/mailbox-turn";

export async function verifiedTimerWatchSubject(
  app: Pick<AppContext, "config" | "sql">,
  conversationId: string,
  subject: CredentialSubject | undefined,
  fromParent: boolean,
): Promise<CredentialSubject | undefined> {
  if (subject?.binding.type !== "timer-watch") return undefined;
  const watchConversationId = subject.binding.conversationId;
  if (
    watchConversationId !== conversationId &&
    !(
      fromParent &&
      (await readThreadLineage(app, conversationId)).some(
        (entry) => entry.conversationId === watchConversationId,
      )
    )
  ) {
    return undefined;
  }
  return verifyTimerWatchCredentialSubject(app, {
    conversationId: watchConversationId,
    subject,
    watchId: subject.binding.watchId,
  })
    ? subject
    : undefined;
}

export function sharedDelegatedSubject(
  batch: readonly MailboxTurnInput[],
): CredentialSubject | undefined {
  const subjects = batch.map((entry) =>
    entry.credentialContext && "subject" in entry.credentialContext
      ? entry.credentialContext.subject
      : undefined,
  );
  const first = subjects[0];
  return first && subjects.every((subject) => isDeepStrictEqual(subject, first))
    ? first
    : undefined;
}
