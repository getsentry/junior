import type { KeyboardEvent } from "react";

export function submitFormOnModEnter(
  event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>,
) {
  if (
    event.defaultPrevented ||
    event.key !== "Enter" ||
    !(event.ctrlKey || event.metaKey) ||
    event.nativeEvent.isComposing
  ) {
    return;
  }
  const form = event.currentTarget.form;
  if (!form) return;
  event.preventDefault();
  form.requestSubmit();
}
