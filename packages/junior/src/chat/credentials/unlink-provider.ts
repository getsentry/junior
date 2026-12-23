import type { AppContext } from "@/app/context-types";
import { deleteProviderIdentityForSlackUser } from "@/chat/identities/sql";
import { deleteUserSignInTokens } from "@/chat/credentials/sign-in-tokens";
import type { UserTokenStore } from "@/chat/credentials/user-token-store";
import {
  deleteMcpAuthSessionsForUserProvider,
  deleteMcpServerSessionId,
  deleteMcpStoredOAuthCredentials,
} from "@/chat/mcp/auth-store";

export async function unlinkProvider(
  app: Pick<AppContext, "config" | "sql" | "state">,
  userId: string,
  provider: string,
  userTokenStore: UserTokenStore,
  slackTeamId?: string,
): Promise<void> {
  const tokens = await userTokenStore.get(userId, provider);
  if (tokens?.account && slackTeamId) {
    await deleteProviderIdentityForSlackUser(
      app,
      app.sql,
      slackTeamId,
      userId,
      provider,
      tokens.account.id,
    );
  }
  await Promise.all([
    userTokenStore.delete(userId, provider),
    deleteMcpStoredOAuthCredentials(app, userId, provider),
    deleteMcpServerSessionId(app, userId, provider),
    deleteMcpAuthSessionsForUserProvider(app, userId, provider),
    deleteUserSignInTokens(app, userId, provider),
  ]);
}
