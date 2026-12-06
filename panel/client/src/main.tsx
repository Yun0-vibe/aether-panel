import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./styles.css";

/* Aether core fingerprint — survives custom branding. */
console.log(
  "%c AETHER PANEL %c github.com/Yun0-vibe/aether-panel · game servers, handled ",
  `background:#4f9bed;color:#fff;font-weight:700;font-family:IBM Plex Sans,sans-serif;border-radius:4px 0 0 4px;padding:3px 7px;`,
  "background:#17191f;color:#8ec2f7;font-family:IBM Plex Mono,monospace;font-size:10px;border-radius:0 4px 4px 0;padding:3px 7px;",
);

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
