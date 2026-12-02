// Deferred classic script listed before the app module, so it runs first (document order). If
// a module fails to load (a missing or stale file) or boot throws, the page used to stay
// painted but dead, with no word why. This shows a short notice with a reload button instead. app.js sets window.__sequenceArenaBooted as its last
// statement. Styles are set from script (allowed by the CSP) so the notice does not depend on
// styles.css having loaded.
(() => {
  const BOOT_TIMEOUT_MS = 15000;
  let shown = false;

  function show() {
    if (shown || window.__sequenceArenaBooted) return;
    shown = true;
    const english = (() => {
      try {
        return window.localStorage.getItem("sequence-arena-locale") === "en";
      } catch {
        return false;
      }
    })();
    const box = document.createElement("div");
    box.className = "boot-failure";
    box.setAttribute("role", "alert");
    Object.assign(box.style, {
      position: "fixed",
      left: "50%",
      bottom: "max(16px, env(safe-area-inset-bottom))",
      transform: "translateX(-50%)",
      zIndex: "2000",
      width: "min(420px, calc(100vw - 24px))",
      padding: "16px 18px",
      borderRadius: "16px",
      background: "#10372e",
      color: "#fff8e9",
      font: "600 15px/1.45 system-ui, sans-serif",
      boxShadow: "0 16px 40px rgba(0, 0, 0, 0.35)",
      display: "flex",
      alignItems: "center",
      gap: "12px",
    });
    const text = document.createElement("p");
    text.style.margin = "0";
    text.style.flex = "1";
    text.textContent = english
      ? "The game could not load. Check your connection and reload."
      : "게임을 불러오지 못했습니다. 연결을 확인한 뒤 다시 불러와 주세요.";
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = english ? "Reload" : "다시 불러오기";
    Object.assign(button.style, {
      flex: "none",
      minHeight: "44px",
      padding: "0 16px",
      border: "0",
      borderRadius: "999px",
      background: "#fff8e9",
      color: "#10372e",
      font: "800 14px system-ui, sans-serif",
      cursor: "pointer",
    });
    button.addEventListener("click", () => window.location.reload());
    box.append(text, button);
    document.body.append(box);
  }

  // A module script that fails to load fires a non-bubbling `error` on its element (captured
  // here on the way down); an exception thrown while app.js evaluates reaches window before
  // boot finishes. Either way the app never finishes booting.
  window.addEventListener(
    "error",
    (event) => {
      if (window.__sequenceArenaBooted) return;
      if (event.target instanceof HTMLScriptElement || event.target === window) {
        show();
      }
    },
    true
  );
  window.setTimeout(show, BOOT_TIMEOUT_MS);
})();
