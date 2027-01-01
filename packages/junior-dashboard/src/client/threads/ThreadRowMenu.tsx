import { Fragment } from "react";
import { useQuery } from "@tanstack/react-query";

import {
  ContextMenuItem,
  ContextMenuLinkItem,
  ContextMenuSeparator,
} from "../components/ui/context-menu";
import { buildThreadMarkdown } from "../markdownExport";
import { useThreadMenuItems, type ThreadMenu } from "./threadMenuItems";
import { threadDetailQueryOptions, readThreadEvents } from "./queries";
import { loadCompleteThreadTranscript } from "./transcript";

export type ThreadRowMenuProps = Omit<
  ThreadMenu,
  "conversation" | "detail" | "getMarkdown"
> & {
  conversation: NonNullable<ThreadMenu["conversation"]>;
};

function useThreadRowMenuGroups(props: ThreadRowMenuProps) {
  const detail = useQuery({
    ...threadDetailQueryOptions(props.threadId),
    enabled: false,
  }).data;
  return useThreadMenuItems({
    ...props,
    detail,
    getMarkdown: detail
      ? async () =>
          buildThreadMarkdown(
            await loadCompleteThreadTranscript({
              detail,
              historyPages: [],
              readPage: (before) => readThreadEvents(props.threadId, before),
            }),
            props.conversation,
          )
      : undefined,
  });
}

export function ThreadRowMenu(props: ThreadRowMenuProps) {
  const groups = useThreadRowMenuGroups(props);
  return groups.map((items, index) => (
    <Fragment key={index}>
      {index > 0 ? <ContextMenuSeparator /> : null}
      {items.map((item) =>
        item.href ? (
          <ContextMenuLinkItem
            href={item.href}
            key={item.key}
            rel="noreferrer"
            target="_blank"
          >
            <item.icon aria-hidden="true" />
            {item.label}
          </ContextMenuLinkItem>
        ) : (
          <Fragment key={item.key}>
            <ContextMenuItem
              closeOnClick={!item.stayOpen}
              disabled={item.disabled}
              onClick={item.onClick}
              shortcut={item.shortcut}
            >
              <item.icon aria-hidden="true" />
              {item.label}
            </ContextMenuItem>
            {item.feedback === undefined ? null : (
              <span className="sr-only" role="status">
                {item.feedback}
              </span>
            )}
          </Fragment>
        ),
      )}
    </Fragment>
  ));
}
