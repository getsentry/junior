import type { PluginRegistration } from "@sentry/junior-plugin-api";
import type { AppContext } from "@/app/context-types";
import { resolveMentions } from "@/chat/identities/mentions";

const MENTIONED_PEOPLE_REGISTRATION_NAME = "mentioned-people";

const LEAD = "The people that this request mentions:";

export function mentionedPeopleRegistration(
  app: Pick<AppContext, "sql">,
): PluginRegistration {
  return {
    manifest: {
      name: MENTIONED_PEOPLE_REGISTRATION_NAME,
      displayName: "Mentioned people",
      description: "Names of the people that a request mentions",
    },
    hooks: {
      async userPrompt(ctx) {
        const [people] = await resolveMentions(app.sql, [
          { texts: [ctx.text] },
        ]);
        const lines = (people ?? []).flatMap((person) => {
          const name = person.fullName ?? person.slackUserName;
          return name ? [`- <@${person.slackUserId}>: ${name}`] : [];
        });
        return lines.length > 0
          ? [{ text: [LEAD, ...lines].join("\n") }]
          : undefined;
      },
    },
  };
}
