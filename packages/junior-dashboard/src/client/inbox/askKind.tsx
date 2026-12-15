import {
  CircleCheck,
  CircleHelp,
  Eye,
  GitMerge,
  Info,
  ListTodo,
  Stamp,
  type LucideIcon,
} from "lucide-react";

import { cn } from "../styles";

const ASK_ICONS: Record<string, LucideIcon> = {
  Approval: Stamp,
  FYI: Info,
  Question: CircleHelp,
  "Merge conflict": GitMerge,
  "Ready to merge": CircleCheck,
  "Review requested": Eye,
  "To do for you": ListTodo,
};

export function askIcon(kind: string): LucideIcon | undefined {
  return ASK_ICONS[kind];
}

export function AskKindIcon(props: {
  className?: string;
  kind: string;
  label?: boolean;
}) {
  const Icon = ASK_ICONS[props.kind];
  if (!Icon) return null;
  return (
    <Icon
      aria-hidden={props.label ? undefined : "true"}
      aria-label={props.label ? props.kind : undefined}
      className={cn(
        "size-3.5 shrink-0 text-dashboard-text-muted",
        props.className,
      )}
      data-ask-kind={props.kind}
      role={props.label ? "img" : undefined}
    />
  );
}
