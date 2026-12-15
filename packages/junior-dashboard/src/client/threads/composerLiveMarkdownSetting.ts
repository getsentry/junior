import { useLocalStorage } from "@uidotdev/usehooks";

const LIVE_MARKDOWN_STORAGE_KEY = "junior:composer:live-markdown";

export function useComposerLiveMarkdown() {
  return useLocalStorage<boolean>(LIVE_MARKDOWN_STORAGE_KEY, true);
}
