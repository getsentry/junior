import type { ReactNode } from "react";

export function SectionTitle(props: { children: ReactNode }) {
  return (
    <h3 className="m-0 min-w-0 break-words font-sans text-sm font-semibold leading-tight text-dashboard-text">
      {props.children}
    </h3>
  );
}
