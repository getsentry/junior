import { useLocalStorage } from "@uidotdev/usehooks";

const WORKING_AGENTS_STORAGE_KEY = "junior:composer:working-agents";

export function useWorkingAgentsSetting() {
  return useLocalStorage<boolean>(WORKING_AGENTS_STORAGE_KEY, true);
}
