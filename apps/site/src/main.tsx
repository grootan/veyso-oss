import React from "react";
import { createRoot } from "react-dom/client";
// Self-hosted rather than fetched from the Google CDN: one fewer third-party
// request, and the same face `apps/web` already ships.
import "@fontsource-variable/space-grotesk";
import "./lib/posthog";
import "./styles/app.css";
import { App } from "./App";

const root = document.getElementById("root");
if (!root) throw new Error("#root is missing from index.html");

createRoot(root).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
