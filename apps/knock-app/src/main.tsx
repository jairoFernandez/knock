import React from "react";
import ReactDOM from "react-dom/client";
import { App } from "./App";
import "./styles.css";
import "./noteBlocks.css";
import { applyPreferences } from "./preferences";
import { bindNativeUndo } from "./textEditing";

applyPreferences();
bindNativeUndo();

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
