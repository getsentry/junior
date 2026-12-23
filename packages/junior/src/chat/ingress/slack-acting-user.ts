import type { AppContext } from "@/app/context-types";
import type { User } from "@sentry/junior-plugin-api";
import type { StateAdapter } from "chat";
import { createSlackActor, parseActorUserId } from "@/chat/actor";
import { isSlackWorkspaceMember } from "@/chat/ingress/workspace-membership";
import { readActorIdentity } from "@/chat/identities/viewer";
import { parseSlackTeamId, type SlackTeamId } from "@/chat/slack-format/ids";
import type { SlackInteractivePayload } from "./slack-payload";

export async function resolveSlackActingUser(
  app: Pick<AppContext, "config" | "sql" | "state">,
  args: {
    botName: string;
    isAuthorAllowed: (userId: string) => Promise<boolean>;
    payload: SlackInteractivePayload;
    state: StateAdapter;
    tell: (slackUserId: string, text: string) => Promise<unknown>;
  },
): Promise<
  { slackUserId: string; teamId: SlackTeamId; user: User } | undefined
> {
  const { payload } = args;
  const slackUserId = parseActorUserId(payload.user?.id);
  const teamId = parseSlackTeamId(payload.team?.id ?? payload.user?.team_id);
  if (!slackUserId || !teamId) {
    throw new Error("Slack interaction payload is missing a user or team");
  }
  if (
    !(await isSlackWorkspaceMember(
      app,
      { user: slackUserId, user_team: payload.user?.team_id },
      args.state,
    )) ||
    !(await args.isAuthorAllowed(slackUserId))
  ) {
    return undefined;
  }
  const user = (
    await readActorIdentity(
      app,
      createSlackActor(teamId, slackUserId, undefined),
    )
  )?.user;
  if (!user) {
    await args.tell(
      slackUserId,
      `${args.botName} does not know your account yet. Sign in to the dashboard, then try again.`,
    );
    return undefined;
  }
  return { slackUserId, teamId, user };
}
