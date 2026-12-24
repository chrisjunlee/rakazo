// Runs before first paint, as a file because the app's CSP blocks inline scripts.
(() => {
  const key = "rakazo.uiAppearance";
  let preference = "system";
  try {
    const stored = localStorage.getItem(key);
    if (stored === "system" || stored === "light" || stored === "dark") preference = stored;
  } catch {}
  const systemLight =
    typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: light)").matches;
  const theme = preference === "system" ? (systemLight ? "light" : "dark") : preference;
  document.documentElement.dataset.theme = theme;
  document.documentElement.style.colorScheme = theme;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    let titleBar = null;
    try {
      const stored = localStorage.getItem("rakazo.titleBarColor");
      if (stored && /^#[0-9a-f]{6}$/i.test(stored)) titleBar = stored.toLowerCase();
    } catch {}
    meta.setAttribute("content", titleBar || (theme === "light" ? "#ffffff" : "#0a0a0a"));
  }
  const overlay = typeof navigator === "object" ? navigator.windowControlsOverlay : undefined;
  if (overlay && overlay.visible) document.documentElement.dataset.titleBar = "wco";
  // macOS draws regular text at 420 (see --font-weight-normal); iPads report a Mac platform too.
  const nav = typeof navigator === "object" ? navigator : undefined;
  if (nav && /^Mac/.test(nav.platform || "") && !(nav.maxTouchPoints > 1)) {
    document.documentElement.dataset.os = "mac";
  }
})();
