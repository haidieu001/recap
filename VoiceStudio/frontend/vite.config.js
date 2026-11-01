import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  base: "./",                 // để Electron load bằng file://
  server: { port: 5173, strictPort: true },
  build: { outDir: "dist", emptyOutDir: true },
});
