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

export function DetailsGroups(props: {
  groups: ReadonlyArray<{ label: string; rows: readonly ReactElement[] }>;
}) {
  return props.groups
    .filter((group) => group.rows.length > 0)
    .map((group) => (
      <DetailsSection key={group.label} rows={group.rows} title={group.label} />
    ));
}

const SECTION_ROW_LIMIT = 3;

export function DetailsSection(props: {
  hidden?: number;
  onShowAll?: () => void;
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
        <ul className="-mx-1.5 my-0 grid list-none p-0">
          {rows.map((row) => (
            <li key={row.key}>{row}</li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

export function DetailsRow(props: {
  children?: ReactNode;
  href?: string | undefined;
  icon: ReactNode;
  menu?: ReactNode;
  onClick?(): void;
  title: ReactNode;
  to?: string | undefined;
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
      <div className="absolute top-1 right-1 opacity-0 transition-opacity group-hover/row:opacity-100 group-focus-within/row:opacity-100 has-[[aria-expanded=true]]:opacity-100 motion-reduce:transition-none [@media(hover:none)]:opacity-100">
        {props.menu}
      </div>
    </div>
  );
}

export function DetailsRowLine(props: { children: ReactNode }) {
  return (
    <div className="line-clamp-2 min-w-0 break-words text-xs leading-4 text-dashboard-text-muted">
      {props.children}
    </div>
  );
}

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
