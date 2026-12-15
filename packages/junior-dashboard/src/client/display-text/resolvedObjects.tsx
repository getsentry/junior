import {
  MAX_OBJECT_LINKS,
  objectLinksReportSchema,
  type OwnedObjectAnnotation,
} from "@sentry/junior/api/schema";
import { useQueries, useQuery } from "@tanstack/react-query";
import pLimit from "p-limit";
import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefCallback,
  type RefObject,
} from "react";

import { fetchDashboardJson } from "../http";

type ObjectBatch = {
  load: (url: string) => Promise<OwnedObjectAnnotation | null>;
};

type MessageObjects = {
  asked: boolean;
  batch: ObjectBatch | undefined;
  request: () => void;
};

const NO_OBJECTS: MessageObjects = {
  asked: false,
  batch: undefined,
  request: () => {},
};

const MessageObjectsContext = createContext<MessageObjects>(NO_OBJECTS);

const NearScreenContext = createContext(true);

const OBJECT_READS = 4;

const OBJECT_STALE_MS = 60_000;

async function fetchObjects(urls: readonly string[]) {
  const chunks: string[][] = [];
  for (let start = 0; start < urls.length; start += MAX_OBJECT_LINKS) {
    chunks.push(urls.slice(start, start + MAX_OBJECT_LINKS));
  }
  const reports = await pLimit(OBJECT_READS).map(chunks, (chunk) =>
    fetchDashboardJson(
      objectLinksReportSchema,
      `/api/objects?${new URLSearchParams(chunk.map((url) => ["url", url]))}`,
    ),
  );
  const objects = new Map<string, OwnedObjectAnnotation>();
  for (const report of reports) {
    for (const item of report.objects) {
      if (item.object) objects.set(item.url, item.object);
    }
  }
  return objects;
}

function createObjectBatch(): ObjectBatch {
  let pending:
    | {
        objects: Promise<Map<string, OwnedObjectAnnotation>>;
        urls: Set<string>;
      }
    | undefined;
  return {
    load(url) {
      if (!pending) {
        const urls = new Set<string>();
        const objects = Promise.resolve().then(() => {
          pending = undefined;
          return fetchObjects([...urls]);
        });
        pending = { objects, urls };
      }
      pending.urls.add(url);
      return pending.objects.then((objects) => objects.get(url) ?? null);
    },
  };
}

function objectLinkQuery(
  batch: ObjectBatch | undefined,
  url: string | undefined,
  enabled: boolean,
) {
  return {
    queryKey: ["object-links", url],
    queryFn: () => batch!.load(url!),
    enabled: enabled && batch !== undefined && url !== undefined,
    staleTime: OBJECT_STALE_MS,
    retry: false,
  };
}

export function MessageObjectsProvider(props: { children: ReactNode }) {
  const parent = useContext(MessageObjectsContext);
  const [batch] = useState(() => parent.batch ?? createObjectBatch());
  const [asked, setAsked] = useState(false);
  const request = useCallback(() => setAsked(true), []);
  const value = useMemo(
    () => ({ asked, batch, request }),
    [asked, batch, request],
  );
  return (
    <MessageObjectsContext.Provider value={value}>
      {props.children}
    </MessageObjectsContext.Provider>
  );
}

export function resolvableUrl(href: string | undefined): string | undefined {
  return href && /^(https?|mailto):/i.test(href) ? href : undefined;
}

export function sameTypeCard(
  live: OwnedObjectAnnotation | undefined,
  objectType: string | undefined,
): OwnedObjectAnnotation | undefined {
  return live && (!objectType || live.objectType === objectType)
    ? live
    : undefined;
}

export function useResolvedObject(href: string | undefined): {
  card: OwnedObjectAnnotation | undefined;
  request: () => void;
  settled: boolean;
} {
  const url = resolvableUrl(href);
  const { asked, batch, request } = useContext(MessageObjectsContext);
  const near = useContext(NearScreenContext);
  const enabled = asked && near;
  const { data, isError } = useQuery(objectLinkQuery(batch, url, enabled));
  return {
    card: enabled ? (data ?? undefined) : undefined,
    request,
    settled: enabled && (data !== undefined || isError),
  };
}

export type ListedObject = {
  card: OwnedObjectAnnotation | undefined;
  settled: boolean;
};

export function useListedObjects(
  hrefs: readonly (string | undefined)[],
): (href: string | undefined) => ListedObject {
  const [ownBatch] = useState(createObjectBatch);
  const batch = useContext(MessageObjectsContext).batch ?? ownBatch;
  const near = useContext(NearScreenContext);
  const urls = [...new Set(hrefs.flatMap((href) => resolvableUrl(href) ?? []))];
  const answers = useQueries({
    queries: urls.map((url) => objectLinkQuery(batch, url, near)),
    combine: (results) =>
      Object.fromEntries(
        results.map((result, index) => [
          urls[index]!,
          {
            card: result.data ?? undefined,
            settled: result.data !== undefined || result.isError,
          },
        ]),
      ),
  });
  return useCallback(
    (href: string | undefined) => {
      const url = resolvableUrl(href);
      const answer = url ? answers[url] : undefined;
      return {
        card: answer?.card,
        settled: url === undefined || Boolean(answer?.settled),
      };
    },
    [answers],
  );
}

export function ResolveWhenVisible(props: {
  block: boolean;
  children: ReactNode;
}) {
  const observe = useWhenVisible(useContext(MessageObjectsContext).request);
  return props.block ? (
    <div className="min-w-0" ref={observe}>
      {props.children}
    </div>
  ) : (
    <span ref={observe}>{props.children}</span>
  );
}

export function useWhenVisible(
  onVisible: () => void,
): RefCallback<HTMLElement> {
  return useCallback(
    (element: HTMLElement | null) => {
      if (!element || typeof IntersectionObserver === "undefined") return;
      const observer = new IntersectionObserver((entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          observer.disconnect();
          onVisible();
        }
      });
      observer.observe(element);
      return () => observer.disconnect();
    },
    [onVisible],
  );
}

const NEAR_SCREEN_SHARE = 0.5;

function scrollParent(element: Element): Element | null {
  for (
    let parent = element.parentElement;
    parent;
    parent = parent.parentElement
  ) {
    if (/auto|scroll/.test(getComputedStyle(parent).overflowY)) return parent;
  }
  return null;
}

function isNearScreen(row: Element, root: Element | null) {
  const box = row.getBoundingClientRect();
  const area = root?.getBoundingClientRect() ?? {
    bottom: window.innerHeight,
    top: 0,
  };
  const margin = (area.bottom - area.top) * NEAR_SCREEN_SHARE;
  return box.bottom >= area.top - margin && box.top <= area.bottom + margin;
}

export function useNearScreen<T extends Element>(): {
  element: RefObject<T | null>;
  near: boolean;
  ref: RefCallback<T>;
} {
  const element = useRef<T>(null);
  const [near, setNear] = useState(
    () => typeof IntersectionObserver === "undefined",
  );
  const ref = useCallback(
    (row: T | null) => {
      element.current = row;
      if (!row || near) return;
      const root = scrollParent(row);
      if (isNearScreen(row, root)) {
        setNear(true);
        return;
      }
      const observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((entry) => entry.isIntersecting)) setNear(true);
        },
        { root, rootMargin: `${NEAR_SCREEN_SHARE * 100}% 0px` },
      );
      observer.observe(row);
      return () => {
        observer.disconnect();
        element.current = null;
      };
    },
    [near],
  );
  return { element, near, ref };
}

export function NearScreenObjects(props: {
  children: ReactNode;
  near: boolean;
}) {
  return (
    <NearScreenContext.Provider value={props.near}>
      {props.children}
    </NearScreenContext.Provider>
  );
}
