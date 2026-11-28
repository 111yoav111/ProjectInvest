import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import "./styles.css";
import { bootLook } from "./appearance";
import { scrollHints } from "./scrollHints";

bootLook();                                   // the user's own look (Settings > Display > Appearance), if any
scrollHints();                                // edge fades on sideways-scrolling rows in WebViews without scroll-driven animations

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
