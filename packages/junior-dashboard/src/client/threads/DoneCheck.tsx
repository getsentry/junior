import type { SVGProps } from "react";

export function DoneCheck(props: SVGProps<SVGSVGElement>) {
  return (
    <svg
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth={2.25}
      viewBox="0 0 16 16"
      {...props}
    >
      <path d="m4.5 8.25 2.5 2.5 4.75-5" />
    </svg>
  );
}
