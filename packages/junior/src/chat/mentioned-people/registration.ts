import type { PluginRegistration } from "@sentry/junior-plugin-api";
import type { AppContext } from "@/app/context-types";
import { resolveMentions } from "@/api/mentions";

/** The registration name of this core feature. */
export const MENTIONED_PEOPLE_REGISTRATION_NAME = "mentioned-people";

const LEAD = "The people that this request mentions:";

/**
 * Core feature that names the people that a request mentions as `<@U…>`,
 * so the model knows who they are without a lookup. Names come only from
 * stored Identities, so a Turn never waits on Slack. A person that Junior
 * does not know is left out.
 */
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
        // No Slack workspace, so only stored Identities resolve.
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
