import { and, asc, eq, isNull } from "drizzle-orm";
import type { JuniorDatabase } from "@/db/db";
import { juniorQuestions } from "@/db/schema";
import { inboxItemQuestion } from "@/questions/request";
import type { UserInputField } from "@/questions/user-input-request";

type SessionMessage = {
  id: string;
  role: "assistant" | "user";
  text: string;
};

type TimedMessage = SessionMessage & { createdAtMs: number };

type AskedQuestion = TimedMessage & { role: "assistant" };

function fieldText(field: UserInputField): string {
  const question = field.description ?? field.label;
  if (field.kind === "text") return question;
  const options = field.options.map(
    ({ description, label, recommended }) =>
      `- ${label}${recommended ? " (recommended)" : ""}${description ? `: ${description}` : ""}`,
  );
  return [
    field.kind === "multi_choice"
      ? `${question} (Choose one or more.)`
      : question,
    "",
    ...options,
  ].join("\n");
}

function askedQuestion(
  row: Pick<
    typeof juniorQuestions.$inferSelect,
    "body" | "createdAt" | "id" | "request"
  >,
): AskedQuestion {
  const request = inboxItemQuestion(row.request);
  return {
    createdAtMs: row.createdAt.getTime(),
    id: row.id,
    role: "assistant",
    text: request
      ? [request.question, ...request.fields.map(fieldText)]
          .filter(Boolean)
          .join("\n\n")
      : row.body,
  };
}

function questionsQuery(db: JuniorDatabase) {
  return db
    .select({
      body: juniorQuestions.body,
      createdAt: juniorQuestions.createdAt,
      id: juniorQuestions.id,
      request: juniorQuestions.request,
    })
    .from(juniorQuestions)
    .orderBy(asc(juniorQuestions.createdAt), asc(juniorQuestions.id))
    .$dynamic();
}

export async function readThreadQuestions(
  db: JuniorDatabase,
  threadId: string,
): Promise<AskedQuestion[]> {
  const rows = await questionsQuery(db).where(
    eq(juniorQuestions.threadId, threadId),
  );
  return rows.map(askedQuestion);
}

export async function readOpenTurnQuestions(
  db: JuniorDatabase,
  threadId: string,
  turnId: string,
): Promise<AskedQuestion[]> {
  const rows = await questionsQuery(db).where(
    and(
      eq(juniorQuestions.threadId, threadId),
      eq(juniorQuestions.turnId, turnId),
      isNull(juniorQuestions.answeredAt),
      isNull(juniorQuestions.closedAt),
    ),
  );
  return rows.map(askedQuestion);
}

export function withQuestions(
  messages: readonly TimedMessage[],
  questions: readonly AskedQuestion[],
): SessionMessage[] {
  const firstMessageAtMs = messages[0]?.createdAtMs ?? 0;
  const waiting = questions.filter(
    (question) => question.createdAtMs >= firstMessageAtMs,
  );
  const merged: TimedMessage[] = [];
  for (const message of messages) {
    while (waiting[0] && waiting[0].createdAtMs < message.createdAtMs) {
      merged.push(waiting.shift()!);
    }
    merged.push(message);
  }
  return [...merged, ...waiting].map(({ id, role, text }) => ({
    id,
    role,
    text,
  }));
}
