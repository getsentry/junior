import { ArrowUpRight, Lock } from "lucide-react";

export function PrivateMemoryIcon() {
  return <Lock aria-label="Private" role="img" size={13} strokeWidth={1.8} />;
}

export function MemoryLinkIcons(props: { private: boolean }) {
  return (
    <span className="flex items-center gap-1.5 pt-1 text-dashboard-text-faint">
      {props.private ? <PrivateMemoryIcon /> : null}
      <ArrowUpRight
        aria-hidden="true"
        className="transition-colors group-hover:text-dashboard-text"
        size={14}
      />
    </span>
  );
}
