import { renderSlackObjectCard } from "./object-card";
import type { SlackEntity } from "./work-object";
import type { MessageCard } from "@/chat/conversations/cards";
import { renderSlackAutomationCard } from "./automation-card";
import type { AppContext } from "@/app/context-types";

/** Text is the accessible fallback, or the visible content without an entity. */
export interface SlackCard {
  entity: SlackEntity | null;
  text: string;
}

/** Select the Slack object renderer for a built-in card. */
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
