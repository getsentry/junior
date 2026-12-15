import type { LucideIcon } from "lucide-react";
import { lazy, Suspense, useEffect, useState } from "react";

import { isPlatformShortcut, platformShortcut } from "../../keyboard";
import { paneDestinationForPath } from "../../components/layout/paneRows";
import { directoryGroupForPath } from "../../components/paletteDirectories";
import type { DashboardHeaderNavItem } from "./layout/DashboardHeader";

const CommandPaletteDialog = lazy(() =>
  import("./CommandPaletteDialog").then((module) => ({
    default: module.CommandPaletteDialog,
  })),
);

export const COMMAND_PALETTE_SHORTCUT = platformShortcut("k");

export const COMMAND_PALETTE_LABEL = "Go to thread";

const DESTINATION_GROUPS: Record<"automations" | "inbox", string> = {
  automations: "Automations",
  inbox: "Threads",
};

export function paletteGroupForPath(
  pathname: string,
  eventLogShown: boolean,
): string | undefined {
  if (eventLogShown) return "Events";
  const destination = paneDestinationForPath(pathname);
  return (
    directoryGroupForPath(pathname) ??
    (destination && DESTINATION_GROUPS[destination])
  );
}

export type PaletteAction = {
  icon: LucideIcon;
  id: string;
  label: string;
  shortcut?: string;
  run(): void;
};

export type CommandPaletteProps = {
  actions?: PaletteAction[];
  activeGroup?: string;
  currentConversationId?: string | undefined;
  navItems: DashboardHeaderNavItem[];
  open: boolean;
  onOpenChange(open: boolean): void;
};

export function CommandPalette(props: CommandPaletteProps) {
  const { onOpenChange, open } = props;
  const [opened, setOpened] = useState(open);
  if (open && !opened) setOpened(true);
  useEffect(() => {
    const toggle = (event: globalThis.KeyboardEvent) => {
      if (!isPlatformShortcut(event, "k") || event.repeat) return;
      event.preventDefault();
      onOpenChange(!open);
    };
    window.addEventListener("keydown", toggle);
    return () => window.removeEventListener("keydown", toggle);
  }, [onOpenChange, open]);

  if (!opened) return null;
  return (
    <Suspense fallback={null}>
      <CommandPaletteDialog {...props} />
    </Suspense>
  );
}
