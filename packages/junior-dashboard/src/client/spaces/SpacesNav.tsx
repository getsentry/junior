import { Plus } from "lucide-react";
import { lazy, Suspense, useState } from "react";
import { Link, useLocation } from "react-router";
import type { SpaceReport } from "@sentry/junior/api/schema";

import {
  browserMenuOnLinks,
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
} from "../components/ui/context-menu";
import {
  StatusIndicator,
  statusIndicatorState,
} from "../threads/StatusIndicator";
import {
  paneEntryClass,
  paneSectionHeadingClass,
} from "../inbox/PaneDestinations";
import { cn } from "../styles";
import { fadeOverflowClass, fadeWhenOverflowing } from "../textFade";
import { useMemberSpacesData } from "./queries";
import { useSpaceActions } from "./SpaceActions";
import { spacePath } from "./spaceRoutes";
import { ThreadIcon } from "../threads/ThreadIcon";

const SpaceFormDialog = lazy(() =>
  import("./SpaceFormDialog").then((module) => ({
    default: module.SpaceFormDialog,
  })),
);

function SpaceNavRow(props: {
  current: boolean;
  phone?: boolean | undefined;
  space: SpaceReport;
}) {
  const { space } = props;
  const actions = useSpaceActions(space);
  return (
    <ContextMenu>
      <ContextMenuTrigger
        {...browserMenuOnLinks}
        className="group list-none"
        render={<li />}
      >
        <Link
          aria-current={props.current ? "page" : undefined}
          className={cn(
            paneEntryClass(props.current ? "page" : undefined, props.phone),
            !props.current && "group-data-popup-open:bg-dashboard-fill-hover",
            "[-webkit-touch-callout:none]",
          )}
          data-row-menu=""
          to={spacePath(space.id)}
        >
          <ThreadIcon
            className="justify-self-center"
            iconId={space.id}
            name={space.name}
            size="sm"
            visibility={space.visibility}
          />
          <span className={fadeOverflowClass} ref={fadeWhenOverflowing}>
            {space.name}
          </span>
          <StatusIndicator state={statusIndicatorState(space)} />
        </Link>
      </ContextMenuTrigger>
      <ContextMenuContent>{actions.rows}</ContextMenuContent>
      {actions.dialogs}
    </ContextMenu>
  );
}

export function SpacesNav(props: {
  conversationSpaceId?: string;
  phone?: boolean;
  signedIn: boolean;
}) {
  const { pathname } = useLocation();
  const spaces = useMemberSpacesData(props.signedIn);
  const [creating, setCreating] = useState(false);
  if (!props.signedIn) return null;
  return (
    <>
      <h2 className={paneSectionHeadingClass}>
        Spaces
        <button
          aria-label="New Space"
          className="-my-1 -mr-1 grid size-6 cursor-pointer place-items-center rounded-md border-0 bg-transparent p-0 text-dashboard-text-muted hover:bg-dashboard-fill-hover hover:text-dashboard-text focus-visible:outline-2 focus-visible:outline-dashboard-focus"
          onClick={() => setCreating(true)}
          title="New Space"
          type="button"
        >
          <Plus aria-hidden="true" size={14} />
        </button>
      </h2>
      {spaces.data && spaces.data.spaces.length > 0 ? (
        <ul aria-label="Spaces" className="m-0 grid gap-0.5 p-0">
          {spaces.data.spaces.map((space) => (
            <SpaceNavRow
              current={
                pathname === spacePath(space.id) ||
                space.id === props.conversationSpaceId
              }
              key={space.id}
              phone={props.phone}
              space={space}
            />
          ))}
        </ul>
      ) : null}
      {creating ? (
        <Suspense fallback={null}>
          <SpaceFormDialog onClose={() => setCreating(false)} />
        </Suspense>
      ) : null}
    </>
  );
}
