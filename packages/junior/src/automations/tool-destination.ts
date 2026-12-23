import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import type { PluginsContext } from "@/chat/plugins/context";
import * as z from "zod";
import {
  parseSlackTeamId,
  type SlackChannelId,
  type SlackTeamId,
} from "@/chat/slack-format/ids";
import { mapBounded } from "@/fan-out";
import type { SlackWorkspaceContext } from "@/chat/slack-workspace";
import {
  resolveSlackChannelRef,
  slackChannelRefParam,
} from "@/threads/slack-channel-ref";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import type { Action } from "@/chat/guardian/guardian";
import type { ScheduledAutomation } from "@/db/scheduled-automation";
import type { AutomationDestination } from "./creator";
import {
  requireToolDestination,
  type AutomationToolCaller,
  type AutomationToolContext,
} from "./tool-access";

export const automationDestinationParam = slackChannelRefParam.describe(
  'Slack channel: "current_conversation" (this conversation\'s channel or DM) or a public channel you are in, by id, mention, or known name, only one the user named. Never a web conversation.',
);

interface ToolDestination {
  destination: AutomationDestination;
  visibility: "public" | "private" | undefined;
}

async function requireDestinationTeamId(
  app: Pick<BaseContext, "config"> & SlackWorkspaceContext,
  context: Pick<AutomationToolContext, "destination">,
  caller: Pick<AutomationToolCaller, "viewer">,
): Promise<SlackTeamId> {
  if (context.destination) {
    const teamId = parseSlackTeamId(context.destination.teamId);
    if (!teamId) {
      throw new ToolInputError(
        'The Slack workspace of this Thread is unknown. Set destination to "current_conversation", or ask from the Slack channel where the automation should deliver.',
      );
    }
    return teamId;
  }
  const teamId = parseSlackTeamId(await app.slackWorkspace.teamId());
  if (!teamId) {
    throw new ToolInputError(
      "No Slack workspace can be chosen from this conversation. Ask from the Slack channel where the automation should deliver.",
    );
  }
  const linked = caller.viewer.identities.some(
    (identity) =>
      identity.provider === "slack" && identity.providerTenantId === teamId,
  );
  if (!linked) {
    throw new ToolInputError(
      "An automation delivers to Slack, and your account has no linked Slack account in this workspace. Link Slack, or ask from the Slack channel where it should deliver.",
    );
  }
  return teamId;
}

export async function resolveToolDestination(
  app: Pick<BaseContext, "config"> &
    Pick<ThreadsContext, "stores"> &
    SlackWorkspaceContext,
  context: Pick<AutomationToolContext, "destination" | "visibility">,
  caller: Pick<AutomationToolCaller, "viewer">,
  value: z.output<typeof automationDestinationParam>,
): Promise<ToolDestination> {
  if (value === "current_conversation") {
    return {
      destination: requireToolDestination(context),
      visibility: context.visibility,
    };
  }
  const teamId = await requireDestinationTeamId(app, context, caller);
  const { channelId, channelName } = await resolveSlackChannelRef(app, {
    field: "destination",
    value,
    teamId,
  });
  const here = context.destination;
  if (here && channelId === here.channelId) {
    return { destination: here, visibility: context.visibility };
  }
  const access = await app.slackWorkspace.checkChannelReadAccess({
    channelId,
    teamId,
  });
  if (!access.allowed) {
    throw new ToolInputError(
      access.reason === "private"
        ? "Only a public channel can be named as a destination. For a private channel or DM, ask from there."
        : access.error,
    );
  }
  const name = access.channelName ?? channelName;
  if (access.isMember !== true) {
    throw new ToolInputError(
      `${app.config.bot.slackUserName} is not in ${name ? `#${name}` : "that channel"}. Someone must add ${app.config.bot.slackUserName} to the channel first.`,
    );
  }
  const destination: AutomationDestination = {
    platform: "slack",
    teamId,
    channelId,
  };
  await app.stores.threads.recordDestinationVisibility({
    destination,
    ...(name ? { channelName: name } : undefined),
    visibility: "public",
  });
  return { destination, visibility: "public" };
}

export async function automationDeliveryTarget(
  app: Pick<BaseContext, "config"> &
    Pick<ThreadsContext, "stores"> &
    Pick<PluginsContext, "plugins"> &
    SlackWorkspaceContext,
  context: AutomationToolContext,
  value: z.output<typeof automationDestinationParam>,
): Promise<NonNullable<Action["target"]>> {
  if (value !== "current_conversation") {
    const channelId = await namedChannelId(app, context, value).catch(
      () => undefined,
    );
    return channelId
      ? await app.slackWorkspace.channelTarget(channelId)
      : { ref: `Slack channel ${value}`, audience: "world" };
  }
  if (!context.destination) {
    return { ref: "this Thread", audience: "internal" };
  }
  const target = await app.slackWorkspace.channelTarget(
    context.destination.channelId,
  );
  return { ...target, ref: `this Thread's ${target.ref}` };
}

export async function storedAutomationDeliveryTarget(
  app: SlackWorkspaceContext,
  automation: Pick<ScheduledAutomation, "id" | "destination" | "outcomes">,
): Promise<NonNullable<Action["target"]>> {
  const channels = new Set([
    automation.destination.channelId,
    ...automation.outcomes.map((outcome) => outcome.destination.channelId),
  ]);
  const targets = await mapBounded([...channels], (channel) =>
    app.slackWorkspace.channelTarget(channel),
  );
  return {
    ref: `Automation ${automation.id}, delivering to ${targets.map((target) => target.ref).join(", ")}`,
    audience: targets.some((target) => target.audience === "world")
      ? "world"
      : "internal",
  };
}

async function namedChannelId(
  app: Pick<BaseContext, "config"> &
    Pick<ThreadsContext, "stores"> &
    Pick<PluginsContext, "plugins"> &
    SlackWorkspaceContext,
  context: AutomationToolContext,
  value: string,
): Promise<SlackChannelId | undefined> {
  const teamId =
    parseSlackTeamId(context.destination?.teamId) ??
    parseSlackTeamId(await app.slackWorkspace.teamId());
  if (!teamId) return undefined;
  const { channelId } = await resolveSlackChannelRef(app, {
    field: "destination",
    value,
    teamId,
  });
  return channelId;
}
