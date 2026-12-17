import type { ReactNode } from "react";
import { SectionTitle } from "./layout/SectionTitle";

export function FactSection(props: {
  action?: ReactNode;
  children: ReactNode;
  title: string;
}) {
  return (
    <section
      aria-label={props.title}
      className="grid min-w-0 gap-2.5 rounded-lg border border-dashboard-border-subtle bg-dashboard-surface-panel p-3"
    >
      <div className="flex min-w-0 items-baseline justify-between gap-3">
        <SectionTitle>{props.title}</SectionTitle>
        {props.action ? (
          <div className="shrink-0 text-xs">{props.action}</div>
        ) : null}
      </div>
      {props.children}
    </section>
  );
}

export function FactList(props: { children: ReactNode }) {
  return (
    <dl className="m-0 grid min-w-0 gap-2 text-xs leading-snug">
      {props.children}
    </dl>
  );
}

export function Fact(props: { children: ReactNode; label: string }) {
  return (
    <div className="flex min-w-0 items-baseline justify-between gap-4">
      <dt className="shrink-0 text-dashboard-text-muted">{props.label}</dt>
      <dd className="m-0 min-w-0 break-words text-right tabular-nums text-dashboard-text">
        {props.children}
      </dd>
    </div>
  );
}
