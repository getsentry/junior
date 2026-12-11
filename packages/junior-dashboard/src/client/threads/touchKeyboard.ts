// Touch keyboards have no Shift+Enter, so Return adds a line there and the
// send button sends.
const TOUCH_KEYBOARD_QUERY = "(pointer: coarse)";

/** Call `onChange` when the device starts or stops typing on touch. */
export function subscribeToTouchKeyboard(onChange: () => void) {
  const media = window.matchMedia(TOUCH_KEYBOARD_QUERY);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

/** True when the device types on a touch keyboard. */
export function touchKeyboardMatches() {
  return window.matchMedia(TOUCH_KEYBOARD_QUERY).matches;
}
