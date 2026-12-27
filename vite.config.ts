import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig(({ mode }) => {
  const port = loadEnv(mode, ".", "VELLUM_PORT").VELLUM_PORT ?? "3847";
  if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535 || Number(port) === 1420)
    throw new Error("VELLUM_PORT 必须是 1–65535 的端口，1420 留给 Vite。");
  return {
    plugins: [
      react(),
      {
        name: "vellum-motion-features",
        apply: "build",
        // Split the dynamic barrel import from the static MotionConfig import.
        resolveDynamicImport(id) {
          if (id === "motion/react") return "\0motion-features";
        },
        load(id) {
          if (id === "\0motion-features") return 'export { domMax } from "motion/react"';
        },
      },
    ],
    clearScreen: false,
    server: {
      port: 1420,
      strictPort: true,
      proxy: {
        "/api": {
          target: "http://127.0.0.1:" + Number(port),
          changeOrigin: true,
        },
      },
    },
    build: {
      target: ["es2021", "chrome105", "safari15"],
      outDir: "dist",
      sourcemap: false,
    },
  };
});
