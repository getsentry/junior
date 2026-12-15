import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  type ReactNode,
} from "react";

import { getDashboardAgentName } from "./agentName";

export function formatDocumentTitle(
  title: string | undefined,
  count?: number,
  agentName = getDashboardAgentName(),
): string {
  const page = title?.trim();
  const name = page ? `${page} - ${agentName}` : agentName;
  return count ? `(${count}) ${name}` : name;
}

type DocumentTitleOwner = {
  clearPage(title: string): void;
  setCount(count: number | undefined): void;
  setPage(title: string): void;
};

function writeDocumentTitle(title: string) {
  if (document.title !== title) document.title = title;
}

const DocumentTitleContext = createContext<DocumentTitleOwner>({
  clearPage: () => undefined,
  setCount: () => undefined,
  setPage: (title) => writeDocumentTitle(formatDocumentTitle(title)),
});

export function DocumentTitleProvider(props: { children: ReactNode }) {
  const page = useRef<string | undefined>(undefined);
  const count = useRef<number | undefined>(undefined);
  const owner = useMemo<DocumentTitleOwner>(() => {
    const apply = () =>
      writeDocumentTitle(formatDocumentTitle(page.current, count.current));
    return {
      clearPage(title) {
        if (page.current !== title) return;
        page.current = undefined;
        queueMicrotask(apply);
      },
      setCount(next) {
        count.current = next;
        apply();
      },
      setPage(title) {
        page.current = title;
        apply();
      },
    };
  }, []);
  return (
    <DocumentTitleContext.Provider value={owner}>
      {props.children}
    </DocumentTitleContext.Provider>
  );
}

export function useDocumentTitle(title: string | undefined): void {
  const owner = useContext(DocumentTitleContext);
  useEffect(() => {
    if (!title?.trim()) return;
    owner.setPage(title);
    return () => owner.clearPage(title);
  }, [owner, title]);
}

export function useDocumentTitleCount(count: number | undefined): void {
  const owner = useContext(DocumentTitleContext);
  useEffect(() => owner.setCount(count), [owner, count]);
}
