import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

import type { MentionablePerson } from "@sentry/junior/api/schema";
import { MatchedLabel } from "../components/MatchedLabel";
import { Kbd } from "../components/ui/kbd";
import { cn } from "../styles";
import type { ComposerReference } from "./composerReferences";

export type ComposerMenuKey = "down" | "up" | "select" | "close" | "view";

export type ComposerInsertion =
  | { text: string }
  | { person: MentionablePerson }
  | { reference: ComposerReference };

export type ComposerTypeahead = {
  query: string | undefined;
  name: string | undefined;
  edited: boolean;
  inserted: string | undefined;
  textbox: HTMLElement | null;
  referenceRect(): DOMRect | undefined;
  insert(insertion: ComposerInsertion): void;
  dismiss(): void;
  end(): void;
  focus(): void;
  holdOpen(held: boolean): void;
  registerKeys(handler: (key: ComposerMenuKey) => boolean): () => void;
};

export type ComposerMenuRow = {
  key: string;
  group: string;
  icon: ReactNode;
  label: string;
  labelMatches?: number[] | undefined;
  hint?: string | undefined;
  details: ReactNode;
  insertion: ComposerInsertion;
  stale?: boolean | undefined;
};

export type ComposerMenuSource = { pending: boolean; rows: ComposerMenuRow[] };

export function ComposerMenu(props: {
  label: string;
  sources: readonly ComposerMenuSource[];
  typeahead: ComposerTypeahead;
}) {
  const { typeahead } = props;
  const pending = props.sources.some((source) => source.pending);
  const rows = sourceRows(props.sources);
  const listboxId = useId();
  const detailsId = useId();
  const [activeKey, setActiveKey] = useState<string>();
  const [placement, setPlacement] = useState<MenuPlacement>();
  const hoverTimer = useRef<number>(undefined);
  const cancelHover = () => window.clearTimeout(hoverTimer.current);
  const open = typeahead.query !== undefined && rows.length > 0;
  const active = Math.max(
    0,
    rows.findIndex((row) => row.key === activeKey),
  );
  const optionId = (index: number) => `${listboxId}-${index}`;

  const [lastQuery, setLastQuery] = useState(typeahead.query);
  if (lastQuery !== typeahead.query) {
    setLastQuery(typeahead.query);
    setActiveKey(undefined);
  }

  const { textbox } = typeahead;
  useEffect(() => {
    if (!open || !textbox) return;
    const place = () => setPlacement(menuPlacement(textbox));
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [open, textbox, typeahead.query]);

  useEffect(() => {
    if (!open) return;
    const move = (delta: number) => {
      cancelHover();
      setActiveKey(rows[(active + delta + rows.length) % rows.length]!.key);
    };
    const actions: Partial<Record<ComposerMenuKey, () => void>> = {
      down: () => move(1),
      up: () => move(-1),
      select: () => {
        const row = rows[active]!;
        if (!row.stale) typeahead.insert(row.insertion);
      },
      close: () => {
        cancelHover();
        typeahead.dismiss();
      },
    };
    return typeahead.registerKeys((key) => {
      const action = actions[key];
      action?.();
      return action !== undefined;
    });
  }, [active, open, rows, typeahead]);

  const ended =
    /\s/.test(typeahead.query ?? "") && !pending && rows.length === 0;
  useEffect(() => {
    if (ended) typeahead.end();
  }, [ended, typeahead]);

  const waiting = typeahead.query !== undefined && !open && pending;
  useEffect(() => {
    if (!waiting) return;
    return typeahead.registerKeys((key) => key === "select");
  }, [typeahead, waiting]);

  useEffect(() => {
    if (!open || !textbox) return;
    textbox.setAttribute("aria-activedescendant", optionId(active));
    textbox.setAttribute("aria-controls", listboxId);
    document
      .getElementById(optionId(active))
      ?.scrollIntoView({ block: "nearest" });
    return () => {
      textbox.removeAttribute("aria-activedescendant");
      textbox.removeAttribute("aria-controls");
    };
  });

  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const endPress = (event: PointerEvent) => {
      const menu = menuRef.current;
      if (!(event.target instanceof Node) || !menu?.contains(event.target)) {
        typeahead.holdOpen(false);
      }
    };
    document.addEventListener("pointerdown", endPress, true);
    return () => {
      document.removeEventListener("pointerdown", endPress, true);
      typeahead.holdOpen(false);
      cancelHover();
    };
  }, [open, typeahead]);

  if (!open || !placement) return null;
  const groups = groupRows(rows);
  return createPortal(
    <div
      className="@container fixed z-50 flex overflow-hidden rounded-lg border border-input bg-secondary shadow-lg"
      onMouseDown={(event) => event.preventDefault()}
      onPointerCancel={() => typeahead.holdOpen(false)}
      onPointerDown={() => typeahead.holdOpen(true)}
      ref={menuRef}
      style={placement}
    >
      <div
        aria-busy={pending}
        aria-label={props.label}
        className="thin-scrollbar min-w-0 flex-1 overflow-y-auto overscroll-contain p-1.5 @lg:w-56 @lg:flex-none"
        id={listboxId}
        onMouseLeave={cancelHover}
        role="listbox"
      >
        {groups.map((group) => (
          <div aria-label={group.label} key={group.label} role="group">
            <div
              aria-hidden="true"
              className="px-2.5 pt-1.5 pb-1 font-sans text-xs font-medium text-dashboard-text-muted"
            >
              {group.label}
            </div>
            {group.rows.map(({ index, row }) => (
              <div
                aria-describedby={index === active ? detailsId : undefined}
                aria-selected={index === active}
                className={cn(
                  "flex cursor-pointer items-center gap-3 rounded-md px-2.5 py-1.5 font-sans text-sm text-foreground select-none",
                  index === active && "bg-dashboard-fill-hover",
                )}
                id={optionId(index)}
                key={row.key}
                onClick={() => {
                  cancelHover();
                  typeahead.holdOpen(false);
                  if (!row.stale) typeahead.insert(row.insertion);
                }}
                onMouseMove={() => {
                  cancelHover();
                  if (index === active) return;
                  hoverTimer.current = window.setTimeout(
                    () => setActiveKey(row.key),
                    HOVER_DWELL_MS,
                  );
                }}
                role="option"
              >
                {row.icon}
                <span className="min-w-0 truncate">
                  <MatchedLabel label={row.label} matches={row.labelMatches} />
                </span>
                {row.hint ? (
                  <span className="ml-auto min-w-0 shrink truncate text-xs text-dashboard-text-muted @lg:hidden">
                    {row.hint}
                  </span>
                ) : null}
              </div>
            ))}
          </div>
        ))}
      </div>
      <div
        className="hidden min-w-0 flex-1 flex-col gap-3 border-l border-input p-3 font-sans @lg:flex"
        id={detailsId}
      >
        {rows[active]!.details}
        <div className="mt-auto flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-dashboard-text-muted">
          <Kbd>Enter</Kbd> insert · <Kbd>Esc</Kbd> close
        </div>
      </div>
    </div>,
    document.body,
  );
}

const HOVER_DWELL_MS = 120;

function sourceRows(sources: readonly ComposerMenuSource[]): ComposerMenuRow[] {
  const rows: ComposerMenuRow[] = [];
  let waiting = false;
  for (const source of sources) {
    for (const row of source.rows)
      rows.push(waiting ? { ...row, stale: true } : row);
    waiting ||= source.pending;
  }
  return rows;
}

function groupRows(rows: readonly ComposerMenuRow[]) {
  const groups: {
    label: string;
    rows: { index: number; row: ComposerMenuRow }[];
  }[] = [];
  for (const [index, row] of rows.entries()) {
    const last = groups.at(-1);
    if (last?.label === row.group) last.rows.push({ index, row });
    else groups.push({ label: row.group, rows: [{ index, row }] });
  }
  return groups;
}

export function ComposerMenuDetails(props: {
  icon?: ReactNode;
  meta?: string | undefined;
  body?: string | undefined;
  title: string;
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-1">
      <div className="flex items-center gap-2 text-sm font-semibold [overflow-wrap:anywhere] text-foreground">
        {props.icon}
        <span className="min-w-0">{props.title}</span>
      </div>
      {props.meta ? (
        <div className="text-xs text-dashboard-text-muted">{props.meta}</div>
      ) : null}
      {props.body ? (
        <p className="thin-scrollbar m-0 mt-1 min-h-0 overflow-y-auto overscroll-contain text-sm [overflow-wrap:anywhere] whitespace-pre-line text-foreground">
          {props.body}
        </p>
      ) : null}
    </div>
  );
}

export type MenuPlacement = {
  left: number;
  width: number;
  maxHeight: number;
  top?: number;
  bottom?: number;
};

const MENU_MAX_REM = 20;
const MENU_GAP_REM = 0.5;
const CARD_MAX_REM = 28;

function rootRem(): number {
  return Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
}

export function composerRect(textbox: HTMLElement): DOMRect {
  return (textbox.closest("form") ?? textbox).getBoundingClientRect();
}

export function menuPlacement(textbox: HTMLElement): MenuPlacement {
  const rem = rootRem();
  const composer = composerRect(textbox);
  const gap = MENU_GAP_REM * rem;
  const above = composer.top;
  const below = window.innerHeight - composer.bottom;
  return {
    left: composer.left,
    width: composer.width,
    maxHeight: Math.min(MENU_MAX_REM * rem, Math.max(above, below) - 2 * gap),
    ...(below > above
      ? { top: composer.bottom + gap }
      : { bottom: window.innerHeight - composer.top + gap }),
  };
}

export function cardPlacement(
  composer: DOMRect,
  reference: DOMRect,
): MenuPlacement {
  const rem = rootRem();
  const gap = MENU_GAP_REM * rem;
  const width = Math.min(CARD_MAX_REM * rem, composer.width);
  const above = reference.top;
  const below = window.innerHeight - reference.bottom;
  return {
    left: Math.max(
      composer.left,
      Math.min(reference.left, composer.right - width),
    ),
    width,
    maxHeight: Math.min(MENU_MAX_REM * rem, Math.max(above, below) - 2 * gap),
    ...(below > above
      ? { top: reference.bottom + gap }
      : { bottom: window.innerHeight - reference.top + gap }),
  };
}
