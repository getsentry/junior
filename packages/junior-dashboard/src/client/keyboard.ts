const isApple =
  typeof navigator !== "undefined" &&
  /Mac|iPhone|iPad/.test(navigator.userAgent);

type ShortcutOptions = {
  alt?: boolean;
};

export function platformShortcut(
  key: string,
  options: ShortcutOptions = {},
): string {
  const letter = key.toUpperCase();
  if (isApple) return `${options.alt ? "⌥" : ""}⌘${letter}`;
  return `Ctrl ${options.alt ? "Alt " : ""}${letter}`;
}

export function isPlatformShortcut(
  event: KeyboardEvent,
  key: string,
  options: ShortcutOptions = {},
): boolean {
  const alt = options.alt ?? false;
  const matches =
    alt && /^[a-z]$/.test(key)
      ? event.code === `Key${key.toUpperCase()}`
      : event.key.toLowerCase() === key;
  return (
    matches &&
    (isApple ? event.metaKey : event.ctrlKey) &&
    event.altKey === alt &&
    !event.shiftKey
  );
}
