import { X } from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "../components/ui/button";

export function RowDismissButton(props: {
  disabled?: boolean;
  look?: ButtonLook;
  label?: string;
  name?: string;
  onClick(): void;
}) {
  const label = props.label ?? "Dismiss";
  return (
    <Button
      aria-label={props.name}
      className={props.look && LOOK_CLASSES[props.look]}
      disabled={props.disabled}
      onClick={props.onClick}
      title={props.look === "icon" ? label : undefined}
      variant="ghost"
    >
      <X aria-hidden="true" size={15} />
      <ButtonLabel look={props.look}>{label}</ButtonLabel>
    </Button>
  );
}

export type ButtonLook = "icon" | "narrow" | "quiet" | "tall";

export const LOOK_CLASSES: Record<ButtonLook, string> = {
  icon: "size-7 p-0",
  narrow: "pointer-coarse:h-11 max-sm:aspect-square max-sm:px-0",
  quiet: "h-7 gap-1.5 px-2 max-sm:w-7 max-sm:px-0",
  tall: "pointer-coarse:h-11 max-sm:px-2",
};

export function ButtonLabel(props: { children: ReactNode; look?: ButtonLook }) {
  if (!props.look || props.look === "tall") return props.children;
  return (
    <span className={props.look === "icon" ? "sr-only" : "max-sm:sr-only"}>
      {props.children}
    </span>
  );
}
