import type * as React from "react";

import { useSingleKeyShortcutsSetting } from "@dashboard/singleKeyShortcut";

export function useMenuShortcut(shortcut: string | undefined) {
  const [enabled] = useSingleKeyShortcutsSetting();
  if (!enabled || !shortcut) return { hint: null, props: {} };
  return {
    hint: (
      <kbd
        aria-hidden="true"
        className="ml-auto pl-4 font-sans text-xs text-muted-foreground max-md:hidden"
      >
        {shortcut.toUpperCase()}
      </kbd>
    ),
    props: {
      "aria-keyshortcuts": shortcut.toUpperCase(),
      "data-shortcut": shortcut,
    },
  };
}

export function runMenuShortcut(
  event: React.KeyboardEvent<HTMLElement> & { preventBaseUIHandler(): void },
) {
  if (event.repeat || event.nativeEvent.isComposing) return;
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  if (!/^[a-z]$/i.test(event.key)) return;
  const item = event.currentTarget.querySelector<HTMLElement>(
    `[data-shortcut="${event.key.toLowerCase()}"]`,
  );
  if (!item) return;
  event.preventDefault();
  event.preventBaseUIHandler();
  if (!item.hasAttribute("data-disabled")) item.click();
}
