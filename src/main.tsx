import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import RoiOverlay from "./RoiOverlay";
import "./styles.css";

const isRoiOverlay = window.location.hash === "#roi-overlay";

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>{isRoiOverlay ? <RoiOverlay /> : <App />}</React.StrictMode>,
);
