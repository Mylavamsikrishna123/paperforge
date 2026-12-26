import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes("node_modules")) return undefined;
          if (id.includes("pdfjs-dist")) return "vendor-pdfjs";
          if (id.includes("@codemirror") || id.includes("@lezer")) return "vendor-codemirror";
          if (id.includes("prosemirror") || id.includes("katex")) return "vendor-visual";
          if (id.includes("yjs") || id.includes("y-protocols") || id.includes("y-codemirror") || id.includes("lib0")) {
            return "vendor-collab";
          }
          return "vendor-react";
        },
      },
    },
  },
  server: {
    host: "127.0.0.1",
    port: 5173,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:4311",
        changeOrigin: true,
      },
      "/yjs": {
        target: "ws://127.0.0.1:4311",
        ws: true,
      },
    },
  },
});
