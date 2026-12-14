import { useLocalStorage } from "@uidotdev/usehooks";

const WORKING_AGENTS_STORAGE_KEY = "junior:composer:working-agents";

/**
 * Edit the browser-only choice to show the child agents that work now above
 * the message box. On by default, so people opt out.
 */
export function useWorkingAgentsSetting() {
  return useLocalStorage<boolean>(WORKING_AGENTS_STORAGE_KEY, true);
}
