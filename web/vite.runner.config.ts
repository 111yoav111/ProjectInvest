import { defineConfig } from "vite";

// The background runner (src/notify/runner.ts) on its own: one plain script for the BackgroundRunner plugin's small
// JavaScript engine (no web page, no modules), written to dist/runners/background.js next to the app.
export default defineConfig({
  build: {
    outDir: "dist/runners",
    emptyOutDir: false,
    target: "es2020",
    minify: true,
    lib: { entry: "src/notify/runner.ts", formats: ["iife"], name: "ProjectInvestRunner", fileName: () => "background.js" },
  },
});
