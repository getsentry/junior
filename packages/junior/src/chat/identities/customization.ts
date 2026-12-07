import type { AppContext } from "@/app/context-types";
import { eq } from "drizzle-orm";
import { userCustomizationTextSchema } from "@/api/schema/user-customization";
import { juniorUsers } from "@/db/schema";

/** Read the saved customization for one user. */
export async function readUserCustomization(
  app: Pick<AppContext, "sql">,
  userId: string,
): Promise<string | undefined> {
  const rows = await app.sql
    .db()
    .select({ customization: juniorUsers.customization })
    .from(juniorUsers)
    .where(eq(juniorUsers.id, userId))
    .limit(1);
  return rows[0]?.customization ?? undefined;
}

/**
 * Save or clear the customization for one user. Returns false when the user
 * does not exist.
 */
export async function saveUserCustomization(
  app: Pick<AppContext, "sql">,
  userId: string,
  customization: string,
): Promise<boolean> {
  // oxlint-disable-next-line junior/no-response-schema-parse -- Write input: the text comes from a tool or a request before it is stored.
  const text = userCustomizationTextSchema.parse(customization);
  const rows = await app.sql
    .db()
    .update(juniorUsers)
    .set({ customization: text || null, updatedAt: new Date() })
    .where(eq(juniorUsers.id, userId))
    .returning({ id: juniorUsers.id });
  return rows.length > 0;
}
