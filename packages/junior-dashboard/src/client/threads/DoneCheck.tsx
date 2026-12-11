import type { SVGProps } from "react";

/**
 * Mark finished work with a small solid check and no ring, so done rows
 * stay quieter than open ones. It inherits the text color.
 */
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
