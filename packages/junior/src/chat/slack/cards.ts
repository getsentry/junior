// oxlint-disable-next-line import/no-cycle -- An existing cycle. The module structure plan removes it.
import { renderSlackObjectCard } from "./object-card";
import type { SlackEntity } from "./work-object";
import type { MessageCard } from "@/threads/cards";
// oxlint-disable-next-line import/no-cycle -- An existing cycle. The module structure plan removes it.
import { renderSlackAutomationCard } from "./automation-card";
import type { AppContext } from "@/app/context-types";

export interface SlackCard {
  entity: SlackEntity | null;
  text: string;
}

export function renderSlackCard(
  app: Pick<AppContext, "config">,
  card: MessageCard,
  threadId: string,
): SlackCard {
  switch (card.kind) {
    case "object":
      return renderSlackObjectCard(app, card, threadId);
    case "automation":
      return renderSlackAutomationCard(app, card);
  }
}
