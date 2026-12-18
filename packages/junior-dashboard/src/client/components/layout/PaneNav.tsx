import { PanelLeft, Plus, Search } from "lucide-react";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { Link, useLocation, useNavigate } from "react-router";

import { getDashboardAgentName } from "../../agentName";
import { HeaderIconButton } from "../../threads/ThreadHeaderActions";
import {
  PANE_WIDTH,
  readPaneWidth,
  savePaneWidth,
  useSidebarFits,
} from "../../threads/threadSidebarLayout";
import { isPlatformShortcut, platformShortcut } from "../../keyboard";
import { DESKTOP_LAYOUT_QUERY } from "../../layoutMedia";
import { FOCUS_REPLY_STATE, COMPOSER_PATH } from "../../threads/threadRoutes";
import { useNewThreadShortcutText } from "../../threads/newThreadShortcut";
import { paneRowLinkState } from "../../inbox/threadOrigin";
import { useInboxThreadOrigin } from "../../inbox/inboxListState";
import { cn } from "../../styles";
import {
  COMMAND_PALETTE_LABEL,
  COMMAND_PALETTE_SHORTCUT,
} from "../../shell/components/CommandPalette";
import { JuniorLogo } from "../JuniorLogo";
import { PaneLinksContext } from "./SecondaryNavigation";
import { toolbarControlBoxClass } from "../ui/button";
import type { DashboardHeaderNavItem } from "../../shell/components/layout/DashboardHeader";
import {
  isInboxView,
  isOldAutomationsPath,
  paneRowForPath,
  paneRowLabel,
  paneRowMark,
  paneRowRoot,
  type PaneRow,
  type PaneRowMark,
} from "./paneRows";
import { NAV_PAGES } from "../../navPages";

const PANE_TOGGLE_SHORTCUT = platformShortcut("b");

export const ZEN_MODE_SHORTCUT = platformShortcut("y", { alt: true });

const PANE_EDGE_CLASS =
  "border-r border-dashboard-border bg-dashboard-surface-panel";

type PaneNavValue = {
  navItems: DashboardHeaderNavItem[];
  onSearch(): void;
  open: boolean;
  profile?: ReactNode;
  spend?: ReactNode;
  setOpen(open: boolean, options?: { focus?: boolean }): void;
  takeToggleFocus(): boolean;
  workspaceActive: boolean;
  currentRow?: PaneRow;
  currentMark?: PaneRowMark;
  lastRow: PaneRow;
  rowPaths: Partial<Record<PaneRow, string>>;
  scroll: Map<string, number>;
  zen: ZenMode;
};

type ZenMode = {
  active: boolean;
  available: boolean;
  toggle(): void;
};

const PaneNavContext = createContext<PaneNavValue | null>(null);

type PaneWidthValue = { setWidth(width: number): void; width: number };

const PaneWidthContext = createContext<PaneWidthValue | null>(null);

const RESIZE_KEY_STEP = 1;

function clampWidth(width: number): number {
  return Math.min(PANE_WIDTH.max, Math.max(PANE_WIDTH.min, width));
}

function rootFontPx(): number {
  return parseFloat(getComputedStyle(document.documentElement).fontSize);
}

function usePaneNav(): PaneNavValue {
  const value = useContext(PaneNavContext);
  if (!value) throw new Error("Pane navigation requires PaneNavProvider");
  return value;
}

export function PaneNavProvider(props: {
  children: ReactNode;
  navItems: DashboardHeaderNavItem[];
  onOpenChange(open: boolean): void;
  onSearch(): void;
  open: boolean;
  profile?: ReactNode;
  spend?: ReactNode;
  workspaceActive: boolean;
}) {
  const focusToggle = useRef(false);
  const desktop = useSidebarFits();
  const [zenOn, setZenOn] = useState(false);
  const zenAvailable = desktop;
  const zenActive = zenOn && zenAvailable;
  const location = useLocation();
  const scroll = useRef(new Map<string, number>()).current;
  const [lastRow, setLastRow] = useState<PaneRow>("inbox");
  const origin = useInboxThreadOrigin();
  const row = paneRowForPath(location, props.navItems, origin);
  const here = `${location.pathname}${location.search}`;
  const [rowPaths, setRowPaths] = useState<Partial<Record<PaneRow, string>>>(
    {},
  );
  if (row && rowPaths[row] !== here && !isOldAutomationsPath(location))
    setRowPaths({ ...rowPaths, [row]: here });
  if (row && row !== lastRow) setLastRow(row);
  const [width, setWidth] = useState(readPaneWidth);
  const widthValue = useMemo(() => ({ setWidth, width }), [width]);
  const { onOpenChange } = props;
  const open = props.open && !zenActive;
  const setOpen = useCallback(
    (next: boolean, options?: { focus?: boolean }) => {
      focusToggle.current = Boolean(options?.focus);
      onOpenChange(next);
    },
    [onOpenChange],
  );
  const toggleZen = useCallback(() => setZenOn((current) => !current), []);
  const zen = useMemo(
    () => ({
      active: zenActive,
      available: zenAvailable,
      toggle: toggleZen,
    }),
    [toggleZen, zenActive, zenAvailable],
  );
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.repeat) return;
      if (!window.matchMedia(DESKTOP_LAYOUT_QUERY).matches) return;
      if (isPlatformShortcut(event, "y", { alt: true })) {
        if (!zenAvailable) return;
        event.preventDefault();
        toggleZen();
      } else if (isPlatformShortcut(event, "b")) {
        event.preventDefault();
        if (zenActive) toggleZen();
        else setOpen(!open);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, setOpen, toggleZen, zenActive, zenAvailable]);
  const value = useMemo(
    () => ({
      currentMark: row ? paneRowMark(location.pathname) : undefined,
      currentRow: row,
      lastRow,
      navItems: props.navItems,
      onSearch: props.onSearch,
      open,
      profile: props.profile,
      rowPaths,
      scroll,
      setOpen,
      spend: props.spend,
      takeToggleFocus: () => {
        const take = focusToggle.current;
        focusToggle.current = false;
        return take;
      },
      workspaceActive: props.workspaceActive,
      zen,
    }),
    [
      lastRow,
      location.pathname,
      open,
      props.navItems,
      props.onSearch,
      props.profile,
      props.spend,
      props.workspaceActive,
      row,
      rowPaths,
      scroll,
      setOpen,
      zen,
    ],
  );
  const paneStyle: CSSProperties & Record<"--pane-width", string> = {
    "--pane-width": `${width}rem`,
  };
  const paneLinks = useMemo(
    () => ({ paneOpen: open, zen: zen.active }),
    [open, zen.active],
  );
  return (
    <PaneNavContext.Provider value={value}>
      <PaneWidthContext.Provider value={widthValue}>
        <PaneLinksContext value={paneLinks}>
          <div className="flex min-h-svh w-full" style={paneStyle}>
            {props.children}
          </div>
        </PaneLinksContext>
      </PaneWidthContext.Provider>
    </PaneNavContext.Provider>
  );
}

export function usePaneBack(): { label: string; to: string } {
  const pane = usePaneNav();
  return {
    label: paneRowLabel(pane.lastRow, pane.navItems),
    to: pane.rowPaths[pane.lastRow] ?? paneRowRoot(pane.lastRow, pane.navItems),
  };
}

export function usePaneRowLink(row: PaneRow): {
  mark?: PaneRowMark;
  state: { paneRow: PaneRow };
  to: string;
} {
  const pane = usePaneNav();
  const root = paneRowRoot(row, pane.navItems);
  const current = pane.currentRow === row;
  const sameInbox = isInboxView(row) && isInboxView(pane.currentRow);
  return {
    mark: current ? pane.currentMark : undefined,
    state: paneRowLinkState(row),
    to: current || sameInbox ? root : (pane.rowPaths[row] ?? root),
  };
}

export function usePaneNavItems(): DashboardHeaderNavItem[] {
  return usePaneNav().navItems;
}

export function usePaneRowScroll(key: string, ready: boolean) {
  const { scroll } = usePaneNav();
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (ready && ref.current) ref.current.scrollTop = scroll.get(key) ?? 0;
  }, [key, ready, scroll]);
  return {
    onScroll: (event: { currentTarget: HTMLElement }) =>
      scroll.set(key, event.currentTarget.scrollTop),
    ref,
  };
}

export function usePaneOpen(): boolean {
  return usePaneNav().open;
}

const NO_ZEN: ZenMode = { active: false, available: false, toggle() {} };

export function useZenMode(): ZenMode {
  return useContext(PaneNavContext)?.zen ?? NO_ZEN;
}

function PaneToggle(props: { open: boolean }) {
  const pane = usePaneNav();
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (props.open === pane.open && pane.takeToggleFocus()) {
      ref.current?.focus();
    }
  }, [pane, props.open]);
  return (
    <HeaderIconButton
      expanded={props.open}
      keyShortcuts="Meta+B Control+B"
      label={props.open ? "Hide sidebar" : "Show sidebar"}
      onClick={() => pane.setOpen(!props.open, { focus: true })}
      ref={ref}
      shortcut={PANE_TOGGLE_SHORTCUT}
    >
      <PanelLeft aria-hidden="true" size={16} strokeWidth={1.9} />
    </HeaderIconButton>
  );
}

function PaneSearch() {
  const pane = usePaneNav();
  return (
    <HeaderIconButton
      keyShortcuts="Meta+K Control+K"
      label={COMMAND_PALETTE_LABEL}
      onClick={pane.onSearch}
      shortcut={COMMAND_PALETTE_SHORTCUT}
    >
      <Search aria-hidden="true" size={16} strokeWidth={1.9} />
    </HeaderIconButton>
  );
}

export function PaneCollapsedControls() {
  const pane = usePaneNav();
  if (pane.open || pane.zen.active) return null;
  return (
    <div className="-ml-2 hidden items-center gap-1 md:flex">
      <PaneToggle open={false} />
      <PaneSearch />
      {pane.spend ? (
        <div className="mr-2 ml-2 hidden lg:flex">{pane.spend}</div>
      ) : null}
    </div>
  );
}

export type PaneNewAction = {
  label: string;
  shortcut?: string;
} & ({ onClick(): void; to?: undefined } | { onClick?: undefined; to: string });

function runNewAction(
  action: PaneNewAction,
  navigate: ReturnType<typeof useNavigate>,
) {
  if (action.onClick) action.onClick();
  else void navigate(action.to, { state: FOCUS_REPLY_STATE });
}

const NEW_THREAD_ACTION: PaneNewAction = {
  label: "New thread",
  to: COMPOSER_PATH,
};

function NewButton(props: { action: PaneNewAction }) {
  const navigate = useNavigate();
  return (
    <HeaderIconButton
      keyShortcuts={props.action.shortcut}
      label={props.action.label}
      onClick={() => runNewAction(props.action, navigate)}
      shortcut={props.action.shortcut}
    >
      <Plus aria-hidden="true" size={16} strokeWidth={2.2} />
    </HeaderIconButton>
  );
}

function PaneNavHeader(props: { newAction: PaneNewAction }) {
  const name = getDashboardAgentName();
  return (
    <div className={cn("max-md:hidden", PANE_EDGE_CLASS)}>
      <div className="box-content flex h-header items-center gap-1.5 border-b border-b-dashboard-border pr-4 pl-3">
        <Link
          aria-label={`${name} home`}
          className={cn(
            toolbarControlBoxClass,
            "block shrink-0 focus-visible:outline focus-visible:outline-2 focus-visible:outline-dashboard-focus/70",
          )}
          to={NAV_PAGES.inbox.to}
        >
          <JuniorLogo size="sm" />
        </Link>
        <PaneSearchBar />
        <NewButton action={props.newAction} />
        <PaneToggle open />
      </div>
    </div>
  );
}

function PaneSearchBar() {
  const pane = usePaneNav();
  return (
    <button
      aria-keyshortcuts="Meta+K Control+K"
      className="@container flex h-8 min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-lg border border-dashboard-border bg-dashboard-control px-2.5 text-left font-sans text-sm text-dashboard-text-muted transition-colors hover:border-dashboard-border-interactive hover:text-dashboard-text focus-visible:outline focus-visible:outline-2 focus-visible:outline-dashboard-focus/70"
      onClick={pane.onSearch}
      title={`Search (${COMMAND_PALETTE_SHORTCUT})`}
      type="button"
    >
      <Search
        aria-hidden="true"
        className="size-4 shrink-0"
        strokeWidth={1.9}
      />
      <span className="min-w-0 flex-1 truncate">Search</span>
      <kbd className="shrink-0 whitespace-nowrap rounded @max-[7.5rem]:hidden border border-dashboard-border px-1.5 py-0.5 font-sans text-2xs text-dashboard-text-faint">
        {COMMAND_PALETTE_SHORTCUT}
      </kbd>
    </button>
  );
}

function usePaneScrollMemory(list: string | undefined) {
  const pane = usePaneNav();
  const ref = useRef<HTMLDivElement>(null);
  const { scroll } = pane;
  const key = list && `pane:${list}`;
  useLayoutEffect(() => {
    const saved = key ? scroll.get(key) : undefined;
    if (!saved || !ref.current) return;
    let frame = 0;
    let tries = 0;
    const restore = () => {
      const scroller = findScroller(ref.current);
      if (scroller && scroller.scrollHeight - scroller.clientHeight >= saved) {
        scroller.scrollTop = saved;
        return;
      }
      if (++tries < 30) frame = requestAnimationFrame(restore);
    };
    restore();
    return () => cancelAnimationFrame(frame);
  }, [key, scroll]);
  return {
    onScrollCapture: (event: { target: EventTarget }) => {
      if (key && event.target instanceof HTMLElement) {
        scroll.set(key, event.target.scrollTop);
      }
    },
    ref,
  };
}

function findScroller(root: HTMLElement | null): HTMLElement | undefined {
  if (!root) return undefined;
  for (const element of root.querySelectorAll<HTMLElement>("*")) {
    const overflow = getComputedStyle(element).overflowY;
    if (
      (overflow === "auto" || overflow === "scroll") &&
      element.scrollHeight > element.clientHeight
    ) {
      return element;
    }
  }
  return undefined;
}

function PaneResizeHandle() {
  const pane = usePaneNav();
  const paneWidth = useContext(PaneWidthContext);
  if (!paneWidth) throw new Error("Pane resizing requires PaneNavProvider");
  const { setWidth, width } = paneWidth;

  const startDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const handle = event.currentTarget;
    handle.setPointerCapture(event.pointerId);
    const startX = event.clientX;
    const startWidth = width;
    const remPx = rootFontPx();
    let next = startWidth;
    const move = (moveEvent: PointerEvent) => {
      const raw = startWidth + (moveEvent.clientX - startX) / remPx;
      if (raw < PANE_WIDTH.min / 2) {
        end();
        pane.setOpen(false, { focus: true });
        return;
      }
      next = clampWidth(raw);
      setWidth(next);
    };
    const end = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", end);
      handle.removeEventListener("pointercancel", end);
      document.body.style.removeProperty("cursor");
      document.body.style.removeProperty("user-select");
      savePaneWidth(next * remPx);
    };
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", end);
    handle.addEventListener("pointercancel", end);
  };

  const stepWidth = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const step =
      event.key === "ArrowLeft"
        ? -RESIZE_KEY_STEP
        : event.key === "ArrowRight"
          ? RESIZE_KEY_STEP
          : 0;
    if (!step) return;
    event.preventDefault();
    const next = clampWidth(width + step);
    setWidth(next);
    savePaneWidth(next * rootFontPx());
  };

  const remPx = rootFontPx();

  return (
    <div
      aria-label="Resize sidebar"
      aria-orientation="vertical"
      aria-valuemax={Math.round(PANE_WIDTH.max * remPx)}
      aria-valuemin={Math.round(PANE_WIDTH.min * remPx)}
      aria-valuenow={Math.round(width * remPx)}
      className="absolute inset-y-0 right-0 z-20 w-2 cursor-col-resize after:absolute after:inset-y-0 after:right-0 after:w-px after:transition-colors hover:after:bg-dashboard-border-interactive focus-visible:outline-none focus-visible:after:bg-dashboard-border-interactive max-md:hidden split:hidden"
      onKeyDown={stepWidth}
      onPointerDown={startDrag}
      role="separator"
      tabIndex={0}
    />
  );
}

export function ListPane(props: {
  children?: ReactNode;
  className?: string;
  newAction?: PaneNewAction;
  scrollList?: string;
}) {
  const pane = usePaneNav();
  const scroll = usePaneScrollMemory(props.scrollList);
  const newThreadShortcut = useNewThreadShortcutText();
  return (
    <div
      className={cn(
        "relative flex h-full min-h-0 min-w-0 flex-col overflow-hidden md:w-[var(--pane-width)] md:shrink-0 split:w-[env(viewport-segment-left_1_0)]",
        !pane.open && "md:hidden",
        props.className,
      )}
    >
      <PaneNavHeader
        newAction={
          props.newAction ?? {
            ...NEW_THREAD_ACTION,
            shortcut: newThreadShortcut,
          }
        }
      />
      <div
        className={cn(
          "relative min-h-0 flex-1",
          !props.children && PANE_EDGE_CLASS,
        )}
        onScrollCapture={scroll.onScrollCapture}
        ref={scroll.ref}
      >
        {props.children}
      </div>
      {pane.profile ? (
        <div className={cn("px-3 pb-3 pt-2 max-md:hidden", PANE_EDGE_CLASS)}>
          {pane.profile}
        </div>
      ) : null}
      <PaneResizeHandle />
    </div>
  );
}
