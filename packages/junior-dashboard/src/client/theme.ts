import { useSyncExternalStore } from "react";

import {
  DASHBOARD_THEME_CHANGE_EVENT,
  DASHBOARD_THEME_STORAGE_KEY,
  type DashboardThemeChoice,
} from "../theme";

function readThemeChoice(): DashboardThemeChoice {
  try {
    const choice = window.localStorage.getItem(DASHBOARD_THEME_STORAGE_KEY);
    return choice === "light" || choice === "dark" ? choice : "system";
  } catch {
    return "system";
  }
}

function subscribe(onChange: () => void): () => void {
  window.addEventListener(DASHBOARD_THEME_CHANGE_EVENT, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(DASHBOARD_THEME_CHANGE_EVENT, onChange);
    window.removeEventListener("storage", onChange);
  };
}

function saveThemeChoice(choice: DashboardThemeChoice): void {
  try {
    if (choice === "system") {
      window.localStorage.removeItem(DASHBOARD_THEME_STORAGE_KEY);
    } else {
      window.localStorage.setItem(DASHBOARD_THEME_STORAGE_KEY, choice);
    }
  } catch {
    return;
  }
  window.dispatchEvent(new Event(DASHBOARD_THEME_CHANGE_EVENT));
}

export function useDashboardThemeChoice(): [
  DashboardThemeChoice,
  (choice: DashboardThemeChoice) => void,
] {
  const choice = useSyncExternalStore(subscribe, readThemeChoice);
  return [choice, saveThemeChoice];
}

function subscribeAppliedTheme(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, {
    attributeFilter: ["data-theme"],
    attributes: true,
  });
  return () => observer.disconnect();
}

function readAppliedTheme(): string | undefined {
  return document.documentElement.dataset["theme"];
}

export function useAppliedDashboardTheme(): string | undefined {
  return useSyncExternalStore(subscribeAppliedTheme, readAppliedTheme);
}
