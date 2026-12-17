import { useState, type ReactNode } from "react";
import type { InboxItemPayload } from "@sentry/junior/api/schema";

import { BottomSheet } from "../components/BottomSheet";
import { Dialog, DialogContent, DialogTitle } from "../components/ui/dialog";
import { DisplayText } from "../display-text/DisplayText";
import { InboxItemActions } from "./InboxItemActions";
import { InboxItemObjects } from "./InboxItemObjects";
import { InboxItemTitle } from "./InboxItemPeople";
import { itemThreadId, inboxItemTitleText } from "./inboxItemFormat";

function useStandsAsOpened(item: InboxItemPayload): boolean {
  const standing = `${item.status}:${Boolean(item.snoozedByViewer)}`;
  const [openedStanding] = useState(standing);
  return standing === openedStanding;
}

function InboxItemBody(props: {
  context?: ReactNode;
  item: InboxItemPayload;
  snooze?: false;
}) {
  const { item } = props;
  return (
    <>
      {item.body ? (
        <InboxItemObjects threadId={itemThreadId(item)}>
          <DisplayText mentions={item.mentions} text={item.body} />
        </InboxItemObjects>
      ) : null}
      <InboxItemActions
        context={props.context}
        item={item}
        snooze={props.snooze}
      />
    </>
  );
}

export function InboxItemSheet(props: {
  context?: ReactNode;
  item: InboxItemPayload;
  onClose(): void;
  snooze?: false;
}) {
  const { item } = props;
  return (
    <BottomSheet
      bodyClassName="grid content-start gap-4 p-4 font-sans text-sm text-dashboard-text"
      label={inboxItemTitleText(item)}
      onClose={props.onClose}
      open={useStandsAsOpened(item)}
      size="content"
      title={<InboxItemTitle item={item} links />}
    >
      <InboxItemBody
        context={props.context}
        item={item}
        snooze={props.snooze}
      />
    </BottomSheet>
  );
}

export function InboxItemDialog(props: {
  item: InboxItemPayload;
  onClose(): void;
}) {
  const { item } = props;
  return (
    <Dialog
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
      open={useStandsAsOpened(item)}
    >
      <DialogContent className="font-sans text-dashboard-text">
        <DialogTitle className="font-sans text-base font-semibold">
          <InboxItemTitle item={item} links />
        </DialogTitle>
        <InboxItemBody item={item} />
      </DialogContent>
    </Dialog>
  );
}
