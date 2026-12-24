import { type AppContext } from "@/app/context";
import type { User } from "@sentry/junior-plugin-api";
import { resolveViewerUser } from "@/chat/identities/viewer";

export function testViewer(email: string): User {
  return { email, id: `test:${email.trim().toLowerCase()}`, identities: [] };
}

export async function signedInViewer(
  app: AppContext,
  email: string,
): Promise<User> {
  const viewer = await resolveViewerUser(app, email);
  if (!viewer) throw new Error(`Expected a viewer for ${email}`);
  return viewer;
}
