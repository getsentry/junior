import { and, asc, eq, isNull } from "drizzle-orm";
import type { MessageAttachment } from "@/chat/attachments/input";
import type { JuniorDatabase } from "@/db/db";
import { juniorQuestions } from "@/db/schema";
import { removeUnopenableLinks } from "@/delivery/acp-links";
import { inboxItemQuestion } from "@/questions/request";
import type { UserInputField } from "@/questions/user-input-request";

export type TimedMessage = {
  createdAtMs: number;
  files?: MessageAttachment[] | undefined;
  id: string;
  role: "assistant" | "user";
  text: string;
};

function fieldText(field: UserInputField): string {
  const question = field.description ?? field.label;
  if (field.kind === "text") return question;
  const hint = field.kind === "multi_choice" ? " (Choose one or more.)" : "";
  const options = field.options.map(
    ({ description, label, recommended }) =>
      `- ${label}${recommended ? " (recommended)" : ""}${description ? `: ${description}` : ""}`,
  );
  return `${question}${hint}\n\n${options.join("\n")}`;
}

export async function readQuestionMessages(
  db: JuniorDatabase,
  threadId: string,
  openInTurnId?: string,
): Promise<TimedMessage[]> {
  const rows = await db
    .select()
    .from(juniorQuestions)
    .where(
      and(
        eq(juniorQuestions.threadId, threadId),
        openInTurnId
          ? and(
              eq(juniorQuestions.turnId, openInTurnId),
              isNull(juniorQuestions.answeredAt),
              isNull(juniorQuestions.closedAt),
            )
          : undefined,
      ),
    )
    .orderBy(asc(juniorQuestions.createdAt), asc(juniorQuestions.id));
  return rows.map(({ body, createdAt, id, request }) => {
    const question = inboxItemQuestion(request);
    return {
      createdAtMs: createdAt.getTime(),
      id,
      role: "assistant",
      text: removeUnopenableLinks(
        question
          ? [question.question, ...question.fields.map(fieldText)]
              .filter(Boolean)
              .join("\n\n")
          : body,
      ),
    };
  });
}

export function placeByTime(
  messages: readonly TimedMessage[],
  additions: readonly TimedMessage[],
): TimedMessage[] {
  const firstAtMs = messages[0]?.createdAtMs ?? Infinity;
  const rest = additions
    .filter(({ createdAtMs }) => createdAtMs >= firstAtMs)
    .sort((left, right) => left.createdAtMs - right.createdAtMs);
  const placed: TimedMessage[] = [];
  for (const message of messages) {
    while (rest[0] && rest[0].createdAtMs < message.createdAtMs) {
      placed.push(rest.shift()!);
    }
    placed.push(message);
  }
  return [...placed, ...rest];
}
