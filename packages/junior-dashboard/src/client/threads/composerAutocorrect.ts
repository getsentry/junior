import { useLocalStorage } from "@uidotdev/usehooks";

const AUTOCORRECT_STORAGE_KEY = "junior:composer:autocorrect";

export function useComposerAutocorrect() {
  return useLocalStorage<boolean>(AUTOCORRECT_STORAGE_KEY, false);
}
