import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useLocation } from "react-router";

import {
  isCodePath,
  isThreadOrigin,
  paneRowForPath,
  type ThreadOrigin,
} from "../components/layout/paneRows";
import { NAV_PAGES } from "../navPages";
import { isSpacePath } from "../spaces/spaceRoutes";
import { useThreadOrigin, type ThreadOpener } from "./threadOrigin";
import {
  inboxViewOfPath,
  inboxViewPath,
  parseInboxView,
  type InboxView,
} from "./inboxModel";

const INBOX_PAGE_SIZE = 25;

type ListPlace = { expandedKey: string; loaded: number };

type LinkedItems = { closed?: string; open?: string };

type InboxListValue = {
  inFlightExpanded: readonly [boolean, (expanded: boolean) => void];
  linkedItems: readonly [
    LinkedItems,
    (update: (current: LinkedItems) => LinkedItems) => void,
  ];
  origin: ThreadOrigin | undefined;
  originSpacePath: string | undefined;
  showComposer(): boolean;
  places: Readonly<Partial<Record<InboxView, ListPlace>>>;
  returnPath: string;
  scroll: Map<InboxView, number>;
  setPlace(view: InboxView, place: Partial<ListPlace>): void;
  setReturnPath(listPath: string): void;
};

const InboxListContext = createContext<InboxListValue | null>(null);

const NEW_PLACE: ListPlace = { expandedKey: "", loaded: INBOX_PAGE_SIZE };

export function InboxListProvider(props: { children: ReactNode }) {
  const [places, setPlaces] = useState<
    Readonly<Partial<Record<InboxView, ListPlace>>>
  >({});
  const [linkedItems, setLinkedItems] = useState<LinkedItems>({});
  const [inFlightExpanded, setInFlightExpanded] = useState(false);
  const [returnPath, setReturnPath] = useState(inboxViewPath("inbox"));
  const location = useLocation();
  const [lastList, setLastList] = useState<ThreadOpener>();
  const opener = useThreadOrigin(location, lastList);
  const originSpacePath =
    opener !== undefined && isSpacePath(opener) ? opener : undefined;
  const origin = isThreadOrigin(opener) ? opener : undefined;
  const row = paneRowForPath(location, [], origin);
  const list = isSpacePath(location.pathname)
    ? location.pathname
    : (originSpacePath ?? (isThreadOrigin(row) ? row : undefined));
  if (list !== lastList) setLastList(list);
  const composerShown = useRef(false);
  const showComposer = useCallback(() => {
    const first = !composerShown.current;
    composerShown.current = true;
    return first;
  }, []);
  const scroll = useRef(new Map<InboxView, number>()).current;
  const setPlace = useCallback(
    (view: InboxView, place: Partial<ListPlace>) =>
      setPlaces((current) => {
        const next = { ...NEW_PLACE, ...current[view], ...place };
        const shown = current[view];
        if (
          shown &&
          shown.expandedKey === next.expandedKey &&
          shown.loaded === next.loaded
        ) {
          return current;
        }
        return { ...current, [view]: next };
      }),
    [],
  );
  const value = useMemo(
    () => ({
      inFlightExpanded: [inFlightExpanded, setInFlightExpanded] as const,
      linkedItems: [linkedItems, setLinkedItems] as const,
      origin,
      originSpacePath,
      places,
      returnPath,
      scroll,
      setPlace,
      setReturnPath,
      showComposer,
    }),
    [
      inFlightExpanded,
      linkedItems,
      origin,
      originSpacePath,
      places,
      returnPath,
      scroll,
      setPlace,
      showComposer,
    ],
  );
  return (
    <InboxListContext.Provider value={value}>
      {props.children}
    </InboxListContext.Provider>
  );
}

function useInboxListContext(): InboxListValue {
  const value = useContext(InboxListContext);
  if (!value) throw new Error("Inbox lists require InboxListProvider");
  return value;
}

function listPathOf(pathname: string, search: string): string {
  const params = new URLSearchParams(search);
  params.delete("item");
  params.delete("snooze");
  const rest = params.toString();
  return rest ? `${pathname}?${rest}` : pathname;
}

export function useInboxListState(ready: boolean) {
  const list = useInboxListContext();
  const location = useLocation();
  const listPath = listPathOf(location.pathname, location.search);
  const view: InboxView = parseInboxView(
    new URLSearchParams(location.search).get("view"),
  );
  const place = list.places[view] ?? NEW_PLACE;
  const { scroll, setPlace } = list;

  useInboxReturnHere(listPath);

  const setExpandedKey = useCallback(
    (expandedKey: string) => setPlace(view, { expandedKey }),
    [setPlace, view],
  );

  const scroller = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (ready && scroller.current)
      scroller.current.scrollTop = scroll.get(view) ?? 0;
  }, [listPath, ready, scroll, view]);

  return {
    expandedKey: place.expandedKey,
    listPath,
    loaded: place.loaded,
    onScroll: (event: { currentTarget: HTMLElement }) =>
      scroll.set(view, event.currentTarget.scrollTop),
    scroller,
    setExpandedKey,
    showMore: () => setPlace(view, { loaded: place.loaded + INBOX_PAGE_SIZE }),
    toggle: (key: string) =>
      setPlace(view, {
        expandedKey: place.expandedKey === key ? "" : key,
      }),
    view,
  };
}

export function useInboxReturnPath(): string {
  const { origin, originSpacePath, returnPath } = useInboxListContext();
  if (originSpacePath) return originSpacePath;
  const codePath = isCodePath(returnPath);
  if (origin === "code") return codePath ? returnPath : NAV_PAGES.code.to;
  const view = origin ?? "conversations";
  return !codePath && inboxViewOfPath(returnPath) === view
    ? returnPath
    : inboxViewPath(view);
}

export function useInboxThreadOrigin(): ThreadOrigin | undefined {
  return useInboxListContext().origin;
}

export function useInboxReturnHere(path: string | undefined) {
  const { setReturnPath } = useInboxListContext();
  useEffect(() => {
    if (path) setReturnPath(path);
  }, [path, setReturnPath]);
}

export function useLinkedInboxItems() {
  return useInboxListContext().linkedItems;
}

export function useInFlightExpanded() {
  return useInboxListContext().inFlightExpanded;
}

export function useShowComposer(): () => boolean {
  return useInboxListContext().showComposer;
}
