import React from "react";
import { createRoot } from "react-dom/client";
import { Player } from "./Player.js";
import { parsePlayerPath } from "./playerLogic.js";
import "./player.css";

const where = parsePlayerPath(window.location.pathname);
createRoot(document.getElementById("player")!).render(
  <React.StrictMode>
    <Player where={where} />
  </React.StrictMode>,
);
