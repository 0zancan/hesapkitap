// Runs in <head> before the page is painted, so the wrong theme never flashes.
// Without a saved choice the theme follows the device.
const Theme = (() => {
  const KEY = "hesapkitap:theme";
  const system = matchMedia("(prefers-color-scheme: dark)");
  const systemTheme = () => system.matches ? "dark" : "light";

  function saved() {
    try {
      const value = localStorage.getItem(KEY);
      return value === "dark" || value === "light" ? value : null;
    } catch {
      return null;
    }
  }

  function apply(theme = saved() || systemTheme()) {
    document.documentElement.dataset.theme = theme;
    document.querySelector('meta[name="theme-color"]').content = theme === "dark" ? "#121815" : "#f5f4ef";
    const button = document.getElementById("themeButton");
    if (button) {
      button.textContent = theme === "dark" ? "☀" : "☾";
      button.title = theme === "dark" ? "Açık moda geç" : "Karanlık moda geç";
      button.setAttribute("aria-label", button.title);
    }
  }

  // Choosing the theme the device already uses returns to following the device.
  function toggle() {
    const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    try {
      if (next === systemTheme()) localStorage.removeItem(KEY);
      else localStorage.setItem(KEY, next);
    } catch {
      // The choice still applies until the page is closed.
    }
    apply(next);
  }

  apply();
  system.addEventListener("change", () => apply());
  document.addEventListener("DOMContentLoaded", () => {
    apply();
    document.getElementById("themeButton").addEventListener("click", toggle);
  });
})();
