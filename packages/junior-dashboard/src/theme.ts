export type DashboardThemeChoice = "dark" | "light" | "system";

export const DASHBOARD_THEME_STORAGE_KEY = "junior-dashboard-theme";

export const DASHBOARD_THEME_CHANGE_EVENT = "junior:dashboard-theme";

export const DASHBOARD_THEME_COLORS = {
  dark: "#000000",
  light: "#ffffff",
} as const;

export const DASHBOARD_THEME_SCRIPT = `(function () {
  var media = window.matchMedia("(prefers-color-scheme: light)");
  function apply() {
    var choice = null;
    try {
      choice = window.localStorage.getItem(${JSON.stringify(DASHBOARD_THEME_STORAGE_KEY)});
    } catch (_error) {}
    var theme =
      choice === "light" || choice === "dark"
        ? choice
        : media.matches
          ? "light"
          : "dark";
    document.documentElement.dataset.theme = theme;
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      meta.setAttribute(
        "content",
        theme === "light" ? ${JSON.stringify(DASHBOARD_THEME_COLORS.light)} : ${JSON.stringify(DASHBOARD_THEME_COLORS.dark)},
      );
    }
  }
  apply();
  media.addEventListener("change", apply);
  window.addEventListener("storage", function (event) {
    if (event.key === null || event.key === ${JSON.stringify(DASHBOARD_THEME_STORAGE_KEY)}) apply();
  });
  window.addEventListener(${JSON.stringify(DASHBOARD_THEME_CHANGE_EVENT)}, apply);
})();`;
