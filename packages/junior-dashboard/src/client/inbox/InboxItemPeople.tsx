import type { InboxItemPayload } from "@sentry/junior/api/schema";

import { PersonReference } from "../components/PersonReference";
import { MentionText } from "../display-text/DisplayText";
import { personFromUser } from "../person";

export function InboxItemTitle(props: {
  item: Pick<InboxItemPayload, "mentions" | "title">;
  links?: boolean;
}) {
  return (
    <MentionText
      links={props.links ?? false}
      mentions={props.item.mentions}
      text={props.item.title}
    />
  );
}

export function InboxItemCloser(props: {
  card?: boolean;
  item: InboxItemPayload;
}) {
  const closer = inboxItemCloser(props.item);
  return closer ? (
    <PersonReference card={props.card} person={personFromUser(closer)} />
  ) : (
    "An agent"
  );
}

function inboxItemCloser(item: InboxItemPayload) {
  return item.answer ? item.answeredBy : item.closedBy;
}
