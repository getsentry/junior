import { ChevronRight, Ellipsis } from "lucide-react";
import type { ReactElement, ReactNode } from "react";
import { Link } from "react-router";

import { SectionTitle } from "../components/layout/SectionTitle";
import { Button } from "../components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "../components/ui/dropdown-menu";
import { Item, ItemContent, ItemMedia } from "../components/ui/item";
import { cn, dashboardCountClass } from "../styles";
import { OutboundIcon } from "../components/OutboundLink";

/**
 * Group one kind of detail in a compact card, such as in event details. A
 * `label` names the card as a region. Cards are flat sections, so a details
 * panel has no nested frames.
 */
export function DetailsCard(props: {
  children: ReactNode;
  count?: number | undefined;
  label?: string | undefined;
  title?: string | undefined;
}) {
  return (
    <section
      aria-label={props.label}
      className="grid min-w-0 gap-1.5 border-t border-dashboard-border-subtle px-1 pt-3 pb-1"
    >
      {props.title ? (
        <h3 className="m-0 flex min-w-0 items-center gap-1.5 break-words font-sans text-xs font-semibold text-dashboard-text">
          {props.title}
          {props.count ? (
            <span className={cn("font-normal", dashboardCountClass)}>
              {props.count.toLocaleString("en-US")}
            </span>
          ) : null}
        </h3>
      ) : null}
      <div className="min-w-0 break-words font-sans text-xs leading-relaxed text-dashboard-text-muted">
        {props.children}
      </div>
    </section>
  );
}

/**
 * List every item of one kind under group titles, such as Running and
 * Finished. Empty groups do not show.
 */
export function DetailsGroups(props: {
  groups: ReadonlyArray<{ label: string; rows: readonly ReactElement[] }>;
}) {
  return props.groups
    .filter((group) => group.rows.length > 0)
    .map((group) => (
      <DetailsSection key={group.label} rows={group.rows} title={group.label} />
    ));
}

// A section that links to its full list shows only this many rows, so one
// long section does not push the others out of the panel.
const SECTION_ROW_LIMIT = 3;

/**
 * Title one section of Conversation details with the rows that can need the
 * reader. When `hidden` rows exist, such as done work, or there are more
 * rows than a section shows, the title links to the full list with a count.
 * The section hides when it has no rows at all.
 */
export function DetailsSection(props: {
  /** How many rows only the full list shows. */
  hidden?: number;
  onShowAll?: () => void;
  /** Keyed rows. */
  rows: readonly ReactElement[];
  title: string;
}) {
  const rows = props.onShowAll
    ? props.rows.slice(0, SECTION_ROW_LIMIT)
    : props.rows;
  const hidden = (props.hidden ?? 0) + props.rows.length - rows.length;
  if (rows.length === 0 && hidden === 0) return null;
  return (
    <section aria-label={props.title} className="grid min-w-0 gap-2">
      <div className="flex min-w-0 items-baseline justify-between gap-3">
        <SectionTitle>{props.title}</SectionTitle>
        {hidden > 0 && props.onShowAll ? (
          // Browsers reset buttons to `text-rendering: auto`, which puts the
          // baseline a pixel off the title's on high-density screens.
          <Button
            className="-mr-1.5 inline-flex items-center gap-0.5 whitespace-nowrap rounded-md px-1.5 py-0.5 text-xs tabular-nums text-dashboard-text-muted [text-rendering:inherit] hover:text-dashboard-text"
            onClick={props.onShowAll}
            size="bare"
            variant="ghost"
          >
            All {rows.length + hidden}
            <ChevronRight aria-hidden="true" className="size-3.5" />
          </Button>
        ) : null}
      </div>
      {rows.length > 0 ? (
        // Rows own their padding, so the hover fill keeps an even inset. The
        // negative margin keeps row text on the panel padding.
        <ul className="-mx-1.5 my-0 grid list-none p-0">
          {rows.map((row) => (
            <li key={row.key}>{row}</li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

/**
 * Lay out one details row: a 16px icon, a title of up to two lines, and
 * optional muted lines under it. A row with `href` opens that link in a new
 * tab, a row with `to` opens a dashboard page, and an `onClick` row is a
 * button.
 * `menu` shows at the end of the row on hover or focus.
 */
export function DetailsRow(props: {
  children?: ReactNode;
  href?: string | undefined;
  icon: ReactNode;
  /** Row actions, such as a menu. They show on hover or focus. */
  menu?: ReactNode;
  onClick?(): void;
  title: ReactNode;
  to?: string | undefined;
  /** Native hover text with detail that the row does not show. */
  tooltip?: string | undefined;
}) {
  const interactive =
    props.href !== undefined ||
    props.to !== undefined ||
    props.onClick !== undefined;
  const hasMenu = Boolean(props.menu);
  const render = props.href ? (
    <a href={props.href} rel="noreferrer" target="_blank" />
  ) : props.to ? (
    <Link to={props.to} />
  ) : props.onClick ? (
    <button onClick={props.onClick} type="button" />
  ) : undefined;
  const row = (
    <Item
      // A touch screen always shows the menu, so the title stops before it.
      className={cn(
        interactive && "group",
        hasMenu && "[@media(hover:none)]:pe-8",
      )}
      render={render}
      title={props.tooltip}
    >
      <ItemMedia>{props.icon}</ItemMedia>
      <ItemContent>
        <span className="line-clamp-2 min-w-0 break-words text-sm font-medium leading-5 text-dashboard-text">
          {props.title}
          {props.href ? <OutboundIcon /> : null}
        </span>
        {props.children}
      </ItemContent>
    </Item>
  );
  if (!hasMenu) return row;
  return (
    <div className="group/row relative min-w-0">
      {row}
      {/* Over the row's end, so the row keeps its full width on hover. */}
      <div className="absolute top-1 right-1 opacity-0 transition-opacity group-hover/row:opacity-100 group-focus-within/row:opacity-100 has-[[aria-expanded=true]]:opacity-100 motion-reduce:transition-none [@media(hover:none)]:opacity-100">
        {props.menu}
      </div>
    </div>
  );
}

/** Place one muted line under the title of a `DetailsRow`, up to two lines. */
export function DetailsRowLine(props: { children: ReactNode }) {
  return (
    <div className="line-clamp-2 min-w-0 break-words text-xs leading-4 text-dashboard-text-muted">
      {props.children}
    </div>
  );
}

/** The menu of one `DetailsRow`: one trigger that shows on hover or focus. */
export function DetailsRowMenu(props: {
  children: ReactNode;
  disabled?: boolean;
  label: string;
}) {
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger
        aria-label={props.label}
        className="grid size-6 place-items-center rounded-md bg-dashboard-surface-panel text-dashboard-text-muted transition-colors hover:bg-dashboard-surface-hover hover:text-dashboard-text focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-dashboard-focus"
        disabled={props.disabled}
      >
        <Ellipsis aria-hidden="true" size={15} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-36 max-w-72">
        {props.children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
