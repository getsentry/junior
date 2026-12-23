import type { BaseContext } from "@/base-context";
import type { CredentialSubject } from "@/chat/credentials/context";
import { verifyTimerWatchCredentialSubject } from "@/chat/credentials/subject";
import { readThreadLineage } from "@/threads/lineage";

export async function verifiedTimerWatchSubject(
  app: Pick<BaseContext, "config" | "sql">,
  threadId: string,
  subject: CredentialSubject | undefined,
  fromParent: boolean,
): Promise<CredentialSubject | undefined> {
  if (subject?.binding.type !== "timer-watch") return undefined;
  const watchThreadId = subject.binding.threadId;
  if (
    watchThreadId !== threadId &&
    !(
      fromParent &&
      (await readThreadLineage(app, threadId)).some(
        (entry) => entry.threadId === watchThreadId,
      )
    )
  ) {
    return undefined;
  }
  return verifyTimerWatchCredentialSubject(app, {
    threadId: watchThreadId,
    subject,
    watchId: subject.binding.watchId,
  })
    ? subject
    : undefined;
}
