const TOUCH_KEYBOARD_QUERY = "(pointer: coarse)";

export function subscribeToTouchKeyboard(onChange: () => void) {
  const media = window.matchMedia(TOUCH_KEYBOARD_QUERY);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

export function touchKeyboardMatches() {
  return window.matchMedia(TOUCH_KEYBOARD_QUERY).matches;
}
