import { renderSlackObjectCard } from "./object-card";
import type { SlackEntity } from "./work-object";
import type { MessageCard } from "@/threads/cards";
import { renderSlackAutomationCard } from "./automation-card";
import type { AppContext } from "@/app/context-types";

export interface SlackCard {
  entity: SlackEntity | null;
  text: string;
}

export function renderSlackCard(
  app: Pick<AppContext, "config">,
  card: MessageCard,
  conversationId: string,
): SlackCard {
  switch (card.kind) {
    case "object":
      return renderSlackObjectCard(app, card, conversationId);
    case "automation":
      return renderSlackAutomationCard(app, card);
  }
}
