import type { AppContext } from "@/app/context-types";
import type { SlackAdapter } from "@chat-adapter/slack";
import type { ChatInstance, StateAdapter } from "chat";
import { runWithSlackInstallationToken } from "@/chat/slack/client";

interface SlackAdapterInternals {
  defaultBotTokenProvider?: () => string | Promise<string>;
  requestContext?: {
    run<T>(context: SlackTokenContext, fn: () => T): T;
  };
  resolveTokenForTeam?: (
    installationId: string,
    isEnterpriseInstall?: boolean,
  ) => Promise<{ botUserId?: string; token: string } | null>;
  verifySignature?: (
    body: string,
    timestamp: string | null,
    signature: string | null,
  ) => boolean;
}

interface SlackTokenContext {
  botUserId?: string;
  enterpriseId?: string | undefined;
  isEnterpriseInstall?: boolean | undefined;
  token: string;
}

export interface SlackInstallationContext {
  enterpriseId?: string | undefined;
  isEnterpriseInstall?: boolean | undefined;
  teamId?: string | undefined;
}

const initializedAdapters = new WeakSet<SlackAdapter>();

async function getConnectedState(
  app: Pick<AppContext, "state">,
  stateAdapter?: StateAdapter,
): Promise<StateAdapter> {
  const state = stateAdapter ?? app.state;
  await state.connect();
  return state;
}

async function ensureSlackAdapterInitialized(
  app: Pick<AppContext, "state">,
  args: {
    adapter: SlackAdapter;
    state?: StateAdapter | undefined;
  },
): Promise<void> {
  if (initializedAdapters.has(args.adapter)) {
    return;
  }
  const state = await getConnectedState(app, args.state);
  await args.adapter.initialize({
    getState: () => state,
  } as ChatInstance);
  // @ts-expect-error non-overlapping boundary cast; rule forbids as-unknown-as chains
  const internals = args.adapter as SlackAdapterInternals;
  if (internals.defaultBotTokenProvider && !args.adapter.botUserId) {
    throw new Error("Slack adapter initialized without a resolved bot user id");
  }
  initializedAdapters.add(args.adapter);
}

export function verifySlackSignature(args: {
  adapter: SlackAdapter;
  body: string;
  request: Request;
}): boolean {
  // @ts-expect-error non-overlapping boundary cast; rule forbids as-unknown-as chains
  const internals = args.adapter as SlackAdapterInternals;
  const verifySignature = internals.verifySignature;
  if (!verifySignature) {
    throw new Error("Slack adapter does not expose signature verification");
  }
  return verifySignature.call(
    args.adapter,
    args.body,
    args.request.headers.get("x-slack-request-timestamp"),
    args.request.headers.get("x-slack-signature"),
  );
}

export async function runWithSlackInstallation<T>(
  app: Pick<AppContext, "state">,
  args: {
    adapter: SlackAdapter;
    installation: SlackInstallationContext;
    state?: StateAdapter | undefined;
    task: () => T | Promise<T>;
  },
): Promise<T> {
  await ensureSlackAdapterInitialized(app, {
    adapter: args.adapter,
    state: args.state,
  });

  // @ts-expect-error non-overlapping boundary cast; rule forbids as-unknown-as chains
  const internals = args.adapter as SlackAdapterInternals;
  if (internals.defaultBotTokenProvider) {
    return await args.task();
  }

  const installationId = args.installation.isEnterpriseInstall
    ? args.installation.enterpriseId
    : args.installation.teamId;
  if (!installationId) {
    throw new Error("Slack installation context is missing team id");
  }
  if (!internals.resolveTokenForTeam || !internals.requestContext) {
    throw new Error("Slack adapter cannot resolve workspace installations");
  }

  const tokenContext = await internals.resolveTokenForTeam.call(
    args.adapter,
    installationId,
    args.installation.isEnterpriseInstall,
  );
  if (!tokenContext) {
    throw new Error(
      `Slack installation token was not found for ${installationId}`,
    );
  }

  return await internals.requestContext.run(
    {
      ...tokenContext,
      enterpriseId: args.installation.enterpriseId,
      isEnterpriseInstall: args.installation.isEnterpriseInstall,
    },
    () => runWithSlackInstallationToken(tokenContext.token, args.task),
  );
}
