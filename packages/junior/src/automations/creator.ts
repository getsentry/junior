import type { Viewer, ViewerIdentity } from "@/operations/viewer";

export type AutomationDestination = {
  platform: "slack";
  teamId: string;
  channelId: string;
};

export function destinationFilterValue(
  destination: AutomationDestination,
): string {
  return `${destination.teamId}:${destination.channelId}`;
}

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
