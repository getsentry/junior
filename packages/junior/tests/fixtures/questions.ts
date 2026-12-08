import type { Identity } from "@sentry/junior-plugin-api";
import type { AppContext } from "@/app/context";
import { resolveViewerUserFromSql } from "@/chat/plugins/viewer";

/**
 * `askUserQuestion` input for one question with two choices, Yes and No,
 * that asks `text`. Its stored item has `text` as its title and body.
 */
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

/**
 * Resolve the Actor of a tool call to the User with `email`.
 * `askUserQuestion` asks the Actor, so the question goes to that person.
 */
export function actorAs(app: AppContext, email: string) {
  return async () => {
    const user = await resolveViewerUserFromSql(app, app.sql.db(), email);
    if (!user) throw new Error(`no user for ${email}`);
    return { identity: { id: `identity:${user.id}` } as Identity, user };
  };
}
