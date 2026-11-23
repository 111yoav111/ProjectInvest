import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

// Dev: `npm run dev` on :5173, API proxied to the Python server on :8765.
import pkg from "./package.json" with { type: "json" };

// Shown in Settings so you can tell which build is installed (CI sets PI_VERSION_CODE).
const BUILD = `${pkg.version}${process.env.PI_VERSION_CODE ? ` (build ${process.env.PI_VERSION_CODE})` : " (local)"}`;

export default defineConfig({
  plugins: [react()],
  define: { __APP_BUILD__: JSON.stringify(BUILD), __APP_BUILD_NUM__: JSON.stringify(Number(process.env.PI_VERSION_CODE || 0)),
            // the repository the app updates itself from: CI's own (never written into the source)
            __APP_REPO__: JSON.stringify(process.env.PI_UPDATE_REPO || "") },
  server: { host: "127.0.0.1", proxy: { "/api": "http://127.0.0.1:8765" } },
  build: { chunkSizeWarningLimit: 900 },
  test: { environment: "node", include: ["src/**/*.test.ts"], setupFiles: ["src/testToday.ts"] },
});
