import type { Identity } from "@sentry/junior-plugin-api";
import type { AppContext } from "@/app/context";
import { resolveViewerUserFromSql } from "@/chat/identities/viewer";

export function ask(text: string, header = "Decision") {
  return [
    {
      question: text,
      header,
      options: [
        { label: "Yes", description: "Go ahead." },
        { label: "No", description: "Stop here." },
      ],
    },
  ];
}

export function actorAs(app: AppContext, email: string) {
  return async () => {
    const user = await resolveViewerUserFromSql(app, app.sql.db(), email);
    if (!user) throw new Error(`no user for ${email}`);
    return { identity: { id: `identity:${user.id}` } as Identity, user };
  };
}
