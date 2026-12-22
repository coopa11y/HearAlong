// Blocking by design: the same small script runs before first paint on every surface.
(() => {
  const key = "hearalong.appearance.v1";
  const system = globalThis.window.matchMedia("(prefers-color-scheme: dark)");
  let choice = "system";
  function apply(value) {
    choice = value === "light" || value === "dark" ? value : "system";
    globalThis.document.documentElement.dataset.theme = choice;
    const dark = choice === "system" ? system.matches : choice === "dark";
    globalThis.document.querySelector('meta[name="theme-color"]').content = dark ? "#0b141e" : "#f3f6f8";
    for (const control of globalThis.document.querySelectorAll("select[data-appearance]")) control.value = choice;
  }
  function restore() {
    try {
      apply(globalThis.localStorage.getItem(key));
    } catch {
      apply(choice);
    }
  }
  restore();
  system.addEventListener("change", () => apply(choice));
  globalThis.window.addEventListener("pageshow", restore);
  globalThis.window.addEventListener("storage", event => {
    if (!event.key || event.key === key) restore();
  });
  globalThis.document.addEventListener("change", ({ target }) => {
    if (!(target instanceof globalThis.HTMLSelectElement) || !target.hasAttribute("data-appearance")) return;
    apply(target.value);
    try {
      globalThis.localStorage.setItem(key, choice);
    } catch {
      /* Keep this document usable. */
    }
  });
})();
