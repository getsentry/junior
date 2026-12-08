import type { Viewer, ViewerIdentity } from "@/api/viewer";

/** Destination of an Automation: a channel or DM, never a thread. */
export type AutomationDestination = {
  platform: "slack";
  teamId: string;
  channelId: string;
};

/** Return the Destination filter value of the dashboard Automations search. */
export function destinationFilterValue(
  destination: AutomationDestination,
): string {
  return `${destination.teamId}:${destination.channelId}`;
}

/**
 * Return whether the account is the stored creator account of the
 * Automation. Automations store their creator as an account of the provider
 * that they deliver to.
 */
function isCreatorAccount(
  identity: ViewerIdentity,
  automation: {
    createdBy: { slackUserId: string };
    destination: AutomationDestination;
  },
): boolean {
  return (
    identity.provider === automation.destination.platform &&
    identity.providerTenantId === automation.destination.teamId &&
    identity.providerSubjectId === automation.createdBy.slackUserId
  );
}

/**
 * Return whether the viewer created the Automation. Both kinds store the
 * creating Junior identity and the creator account. The account check keeps
 * the creator a creator when the identity lookup of a tool call returns
 * nothing.
 */
export function isAutomationCreator(
  viewer: Viewer,
  automation: {
    creatorIdentityId: string;
    createdBy: { slackUserId: string };
    destination: AutomationDestination;
  },
): boolean {
  return viewer.identities.some(
    (identity) =>
      identity.id === automation.creatorIdentityId ||
      isCreatorAccount(identity, automation),
  );
}
