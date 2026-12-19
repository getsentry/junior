import type { PluginRegistration } from "@sentry/junior-plugin-api";
import type { AppContext } from "@/app/context-types";
// oxlint-disable-next-line import/no-cycle -- An existing cycle. The module structure plan removes it.
import { resolveMentions } from "@/api/mentions";

export const MENTIONED_PEOPLE_REGISTRATION_NAME = "mentioned-people";

const LEAD = "The people that this request mentions:";

export function mentionedPeopleRegistration(
  app: Pick<AppContext, "config" | "slackUsers" | "sql" | "state">,
): PluginRegistration {
  return {
    manifest: {
      name: MENTIONED_PEOPLE_REGISTRATION_NAME,
      displayName: "Mentioned people",
      description: "Names of the people that a request mentions",
    },
    hooks: {
      async userPrompt(ctx) {
        const [people] = await resolveMentions(app, app.sql, [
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
