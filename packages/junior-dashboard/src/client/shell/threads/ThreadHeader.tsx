import { useEffect, useRef, useState, type ReactNode } from "react";
import { Archive, Ellipsis, Info, PanelRight, Search, X } from "lucide-react";
import type { ThreadAgentTreeNode } from "@sentry/junior/api/schema";

import { ActionSheet } from "../../components/BottomSheet";
import { Button } from "../../components/ui/button";
import { cn } from "../../styles";
import {
  MobileHeaderActionsPortal,
  MobileHeaderTitlePortal,
} from "../../components/layout/DashboardChrome";
import {
  ThreadHeaderActions,
  HeaderIconButton,
} from "../../threads/ThreadHeaderActions";
import {
  isThreadParticipant,
  useThreadMenuItems,
  type ThreadMenu,
} from "../../threads/threadMenuItems";
import {
  EditableThreadTitle,
  type ThreadTitleEdit,
} from "../../threads/EditableThreadTitle";
import { ChildAgentTags } from "../../threads/ChildAgentTags";
import { ContextTag } from "../../threads/ThreadContextTags";
import { ThreadBreadcrumb } from "../../threads/ThreadBreadcrumb";
import { useMenuSheet } from "../../threads/useMenuSheet";
import {
  THREAD_MENU_BUTTON_CLASS,
  ThreadOverflowMenu,
} from "../../threads/ThreadOverflowMenu";
import { TranscriptSearchBar } from "../../threads/TranscriptSearchBar";
import type { TranscriptViewMode } from "../../threads/transcriptRenderModel";
import {
  useTranscriptFindShortcut,
  type TranscriptSearchMatch,
} from "../../threads/transcriptSearch";
import { MOBILE_LAYOUT_QUERY } from "../../layoutMedia";
import { isPlatformShortcut, platformShortcut } from "../../keyboard";
import { useZenMode } from "../../components/layout/PaneNav";
import { fadeOverflowClass, fadeWhenOverflowing } from "../../textFade";

const DETAILS_TOGGLE_SHORTCUT = platformShortcut("b", { alt: true });

const NO_ANCHOR = { current: null };

export function ThreadHeader(props: {
  agentTree?: readonly ThreadAgentTreeNode[] | undefined;
  archived?: boolean | undefined;
  contextTag?: ReactNode;
  detailsClosedByReader?: boolean | undefined;
  detailsOpen: boolean;
  errors: readonly string[];
  onDetailsClick(): void;
  forks?: ReactNode;
  icon?: ReactNode;
  menu: ThreadMenu;
  pending?: boolean;
  onSearchChange(value: string): void;
  onViewChange(value: TranscriptViewMode): void;
  privacy: ReactNode;
  rename?: ThreadTitleEdit | undefined;
  search: string;
  searchMatch: TranscriptSearchMatch;
  sidebarToggle?: ReactNode | undefined;
  space?: ReactNode;
  state?: ReactNode;
  title: string;
  view: TranscriptViewMode;
}) {
  const detailsOpen = props.detailsOpen;
  const detailsButtonRef = useRef<HTMLButtonElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const headerRef = useRef<HTMLElement>(null);
  const wasDetailsOpen = useRef(detailsOpen);
  const [searchOpen, setSearchOpen] = useState(false);
  const sheet = useMenuSheet();
  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchOpenVisible =
    props.view === "rich" && (searchOpen || props.search.length > 0);
  const zen = useZenMode();
  const { onDetailsClick } = props;
  const openDetails = () => {
    if (zen.active) zen.toggle();
    if (!detailsOpen) onDetailsClick();
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isPlatformShortcut(event, "b", { alt: true }) || event.repeat) {
        return;
      }
      if (window.matchMedia(MOBILE_LAYOUT_QUERY).matches) return;
      event.preventDefault();
      if (zen.active) zen.toggle();
      else onDetailsClick();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onDetailsClick, zen]);

  const lastFocusRef = useRef<Element | null>(null);
  useEffect(() => {
    const onFocusIn = (event: FocusEvent) => {
      lastFocusRef.current =
        event.target instanceof Element ? event.target : null;
    };
    document.addEventListener("focusin", onFocusIn);
    return () => document.removeEventListener("focusin", onFocusIn);
  }, []);

  const detailsClosedByReader = props.detailsClosedByReader;
  useEffect(() => {
    if (
      wasDetailsOpen.current &&
      !detailsOpen &&
      detailsClosedByReader &&
      document.activeElement === document.body &&
      !lastFocusRef.current?.isConnected
    ) {
      const trigger = window.matchMedia(MOBILE_LAYOUT_QUERY).matches
        ? menuButtonRef.current
        : detailsButtonRef.current;
      trigger?.focus({ preventScroll: true });
    }
    wasDetailsOpen.current = detailsOpen;
  }, [detailsOpen, detailsClosedByReader]);

  useEffect(() => {
    if (!searchOpenVisible) return;
    searchInputRef.current?.focus();
  }, [searchOpenVisible]);

  const closeSearch = () => {
    setSearchOpen(false);
    if (props.search.length > 0) props.onSearchChange("");
  };

  const toggleSearch = () => {
    if (searchOpenVisible) {
      closeSearch();
      return;
    }
    setSearchOpen(true);
  };

  useTranscriptFindShortcut({
    anchorRef: props.view === "raw" ? NO_ANCHOR : headerRef,
    inputRef: searchInputRef,
    onOpen: toggleSearch,
    open: searchOpenVisible,
  });

  const menuGroups = useThreadMenuItems(props.menu);
  const sheetGroups = [
    [
      ...(props.view === "rich"
        ? [
            {
              icon: searchOpenVisible ? X : Search,
              key: "search",
              label: searchOpenVisible ? "Hide search" : "Search transcript",
              onClick: toggleSearch,
            },
          ]
        : []),
      {
        icon: Info,
        key: "details",
        label: "Thread details",
        onClick: props.onDetailsClick,
      },
    ],
    ...menuGroups,
  ].map((items) =>
    props.pending ? items.map((item) => ({ ...item, disabled: true })) : items,
  );

  const rename = isThreadParticipant(props.menu) ? props.rename : undefined;
  const titleText = (
    <span className={fadeOverflowClass} ref={fadeWhenOverflowing}>
      {props.title}
    </span>
  );
  const titleClass =
    "font-display text-base font-medium leading-6 tracking-tight";
  const title =
    props.view === "raw" && !rename?.editing ? (
      <>
        <h2 className="m-0 min-w-0 font-display text-base font-medium leading-6 tracking-tight">
          <button
            className="flex max-w-full cursor-pointer text-left text-dashboard-text-muted hover:text-dashboard-text hover:underline"
            onClick={() => props.onViewChange("rich")}
            title="Back to thread"
            type="button"
          >
            {titleText}
          </button>
        </h2>
        <span aria-hidden="true" className="text-dashboard-text-faint">
          ›
        </span>
        <span
          aria-current="page"
          className="shrink-0 font-display text-base font-medium leading-6 tracking-tight"
        >
          Event log
        </span>
      </>
    ) : (
      <h2
        aria-current="page"
        className={cn(
          "m-0 flex min-w-0",
          titleClass,
          rename?.editing && "min-w-1/2 flex-1",
        )}
      >
        {rename ? (
          <EditableThreadTitle
            {...rename}
            className={titleClass}
            title={props.title}
          >
            {titleText}
          </EditableThreadTitle>
        ) : (
          titleText
        )}
      </h2>
    );

  const childAgentTags = <ChildAgentTags node={props.agentTree?.at(-1)} />;
  const archivedTag = props.archived ? (
    <ContextTag
      className="shrink-0"
      icon={<Archive aria-hidden="true" className="size-3 shrink-0" />}
      label="Archived"
    />
  ) : null;

  const showMobileHeader =
    searchOpenVisible ||
    props.errors.length > 0 ||
    Boolean(props.forks) ||
    Boolean(props.agentTree);

  const mobileTitle = (
    <span
      className={cn(MOBILE_TITLE_CLASS, fadeOverflowClass)}
      ref={fadeWhenOverflowing}
    >
      {titleText}
    </span>
  );

  return (
    <>
      <MobileHeaderTitlePortal>
        {props.state}
        {props.icon}
        {props.view === "raw" && !rename?.editing ? (
          <h1 className="m-0 flex min-w-0 flex-1 items-center gap-1.5">
            <span
              className={cn(
                MOBILE_TITLE_CLASS,
                fadeOverflowClass,
                "text-dashboard-text-muted",
              )}
              ref={fadeWhenOverflowing}
            >
              {titleText}
            </span>
            <span aria-hidden="true" className="text-dashboard-text-faint">
              ›
            </span>
            <span
              className={cn(MOBILE_TITLE_CLASS, "shrink-0 text-dashboard-text")}
            >
              Event log
            </span>
          </h1>
        ) : (
          <h1 className="m-0 flex min-w-0 flex-1 text-dashboard-text">
            {rename ? (
              <EditableThreadTitle
                {...rename}
                className={MOBILE_TITLE_CLASS}
                title={props.title}
              >
                {mobileTitle}
              </EditableThreadTitle>
            ) : (
              mobileTitle
            )}
          </h1>
        )}
        {archivedTag}
        {props.contextTag}
      </MobileHeaderTitlePortal>
      <MobileHeaderActionsPortal>
        <Button
          aria-expanded={sheet.open}
          aria-haspopup="dialog"
          aria-label="Thread menu"
          className={cn(THREAD_MENU_BUTTON_CLASS, "size-10 rounded-lg")}
          onClick={sheet.show}
          ref={menuButtonRef}
          size="icon"
          variant="ghost"
        >
          <Ellipsis aria-hidden="true" size={20} strokeWidth={2} />
        </Button>
        {sheet.open ? (
          <ActionSheet
            groups={sheetGroups}
            onClose={sheet.close}
            title={props.title}
          />
        ) : null}
      </MobileHeaderActionsPortal>
      <header
        ref={headerRef}
        className={cn(
          "relative z-10 border-b md:z-30 border-dashboard-border bg-dashboard-bg",
          !showMobileHeader && "hidden md:block",
        )}
      >
        <div className="hidden h-header min-w-0 items-center justify-between gap-2 pl-6 pr-4 md:flex">
          <div
            className={cn(
              "flex min-w-0 items-center gap-2",
              rename?.editing && "flex-1",
            )}
          >
            {props.sidebarToggle ? (
              <div className="shrink-0 empty:hidden">{props.sidebarToggle}</div>
            ) : null}
            {props.state}
            {props.icon}
            {props.agentTree ? (
              <ThreadBreadcrumb current={title} nodes={props.agentTree} />
            ) : (
              title
            )}
            {archivedTag}
            {childAgentTags}
            {props.contextTag}
            {props.space}
            {props.privacy ? (
              <span className="shrink-0">{props.privacy}</span>
            ) : null}
          </div>
          <div
            className="flex shrink-0 items-center gap-1"
            inert={props.pending}
          >
            {props.view === "rich" ? (
              <HeaderIconButton
                keyShortcuts={
                  searchOpenVisible ? undefined : "Meta+F Control+F"
                }
                label={searchOpenVisible ? "Hide search" : "Search transcript"}
                onClick={toggleSearch}
                pressed={searchOpenVisible}
                shortcut={searchOpenVisible ? undefined : platformShortcut("f")}
              >
                {searchOpenVisible ? (
                  <X aria-hidden="true" size={16} strokeWidth={1.9} />
                ) : (
                  <Search aria-hidden="true" size={16} strokeWidth={1.9} />
                )}
              </HeaderIconButton>
            ) : null}
            <ThreadOverflowMenu>
              <ThreadHeaderActions
                menu={props.menu}
                onDetailsClick={props.onDetailsClick}
                onSearchClick={toggleSearch}
                placement="desktop"
                searchOpen={searchOpenVisible}
              />
            </ThreadOverflowMenu>
            {detailsOpen ? null : (
              <HeaderIconButton
                ref={detailsButtonRef}
                expanded={false}
                keyShortcuts="Meta+Alt+B Control+Alt+B"
                label="Thread details"
                onClick={openDetails}
                shortcut={DETAILS_TOGGLE_SHORTCUT}
              >
                <PanelRight aria-hidden="true" size={16} strokeWidth={1.9} />
              </HeaderIconButton>
            )}
          </div>
        </div>
        {props.forks ? (
          <div className="hidden px-7 pb-2.5 md:block">{props.forks}</div>
        ) : null}
        {props.agentTree ? (
          <div className="flex min-w-0 items-center justify-between gap-2 px-4 py-2 md:hidden">
            <ThreadBreadcrumb nodes={props.agentTree} />
            <div className="flex shrink-0 items-center gap-1.5">
              {childAgentTags}
            </div>
          </div>
        ) : null}
        {props.forks ? (
          <div className="px-4 py-2 md:hidden">{props.forks}</div>
        ) : null}
        {searchOpenVisible ? (
          <TranscriptSearchBar
            className="inset-x-3 md:left-auto md:right-4 md:w-[max(20rem,25vw)]"
            inputRef={searchInputRef}
            match={props.searchMatch}
            onChange={props.onSearchChange}
            onClose={closeSearch}
            value={props.search}
          />
        ) : null}
        {props.errors.map((error) => (
          <div className="px-4 pb-3 text-xs text-red-300 md:px-7" key={error}>
            {error}
          </div>
        ))}
      </header>
    </>
  );
}

const MOBILE_TITLE_CLASS = "font-display text-base font-medium";
