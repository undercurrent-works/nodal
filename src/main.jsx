import "./steadyReads.js"; // first: makes every chain read ask again when a node refuses
import React from "react";
import ReactDOM from "react-dom/client";
import NodalLanding from "./App.jsx";

ReactDOM.createRoot(document.getElementById("root")).render(
  <React.StrictMode>
    <NodalLanding />
  </React.StrictMode>
);
