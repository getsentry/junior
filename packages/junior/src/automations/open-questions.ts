import { and, asc, eq } from "drizzle-orm";
import type { JuniorDatabase } from "@/db/db";
import { juniorInboxItems, juniorQuestions } from "@/db/schema";
import { inboxItemAddedByAutomation } from "@/inbox-items/access";
import { itemQuestion } from "@/inbox-items/question-content";

const OPEN_AUTOMATION_QUESTION_LIMIT = 20;

export async function listOpenAutomationQuestions(
  db: JuniorDatabase,
  automationId: string,
): Promise<Array<{ id: string; title: string }>> {
  return await db
    .select({ id: juniorInboxItems.id, title: juniorQuestions.title })
    .from(juniorInboxItems)
    .innerJoin(juniorQuestions, itemQuestion)
    .where(
      and(
        eq(juniorInboxItems.status, "open"),
        inboxItemAddedByAutomation(automationId),
      ),
    )
    .orderBy(asc(juniorInboxItems.createdAt), asc(juniorInboxItems.id))
    .limit(OPEN_AUTOMATION_QUESTION_LIMIT);
}
