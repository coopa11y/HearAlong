import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { RootApp } from "./RootApp.js";
import { registerServiceWorker } from "./registerServiceWorker.js";
import "./navigation.css";
import "./styles.css";
import "./setup.css";
import "./library.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <RootApp />
  </StrictMode>,
);

if (import.meta.env.PROD && "serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    void registerServiceWorker(navigator.serviceWorker);
  });
}
