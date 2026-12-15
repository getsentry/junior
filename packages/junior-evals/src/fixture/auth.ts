import type { AppContext } from "@/app/context";
import { createUserTokenStore } from "@/chat/capabilities/factory";
import {
  deleteMcpAuthSessionsForUserProvider,
  deleteMcpServerSessionId,
  deleteMcpStoredOAuthCredentials,
} from "@/chat/mcp/auth-store";
import type { RequestApp } from "./slack";

export async function completeAuthorization(args: {
  app: RequestApp;
  link: string | undefined;
  provider: string;
  userId: string;
}): Promise<void> {
  const { link } = args;
  if (!link) {
    throw new Error(`The agent gave ${args.userId} no authorization link`);
  }
  const approval = await fetch(link, { redirect: "manual" });
  const location = approval.headers.get("location");
  if (!location) {
    throw new Error(`The authorization link returned ${approval.status}`);
  }
  const callback = new URL(location);
  if (!callback.pathname.endsWith(`/${args.provider}`)) {
    throw new Error(
      `The authorization link is for ${callback.pathname}, not ${args.provider}`,
    );
  }
  const response = await args.app.request(
    `${callback.pathname}${callback.search}`,
  );
  if (response.status !== 200) {
    throw new Error(
      `The ${args.provider} callback returned ${response.status}: ${await response.text()}`,
    );
  }
}

export async function forgetAuthorizations(
  appContext: AppContext,
  userIds: string[],
): Promise<void> {
  const app = appContext;
  const tokens = createUserTokenStore(app);
  await Promise.all(
    app.catalog
      .getProviders()
      .flatMap(({ manifest }) =>
        userIds.flatMap((userId) => [
          tokens.delete(userId, manifest.name),
          deleteMcpAuthSessionsForUserProvider(app, userId, manifest.name),
          deleteMcpStoredOAuthCredentials(app, userId, manifest.name),
          deleteMcpServerSessionId(app, userId, manifest.name),
        ]),
      ),
  );
}
