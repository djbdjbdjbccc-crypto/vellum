import React from "react";
import ReactDOM from "react-dom/client";
import "./styles/theme.css";
import "./styles/writing.css";
import App from "./App";
import "./styles/feedback.css";
import { LazyMotion, MotionConfig } from "motion/react";

const features = () => import("motion/react").then((m) => m.domMax);

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <MotionConfig reducedMotion="user">
      <LazyMotion features={features} strict>
        <App />
      </LazyMotion>
    </MotionConfig>
  </React.StrictMode>,
);
