import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Big, rarely-changing libraries go into their own chunks so the browser can cache them
// between releases: React, and the 3D stack (three + react-three-fiber + drei).
function vendorChunk(id: string): string | undefined {
  if (!id.includes("node_modules")) return undefined;
  if (/[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/.test(id)) return "react";
  return "vendor-3d";
}

export default defineConfig({
  plugins: [react()],
  build: {
    chunkSizeWarningLimit: 1800, // the 3D stack is one large, cached chunk
    rollupOptions: { output: { manualChunks: vendorChunk } },
  },
  server: {
    port: 5173,
    proxy: {
      "/api": "http://127.0.0.1:8000",
      "/ws": { target: "ws://127.0.0.1:8000", ws: true },
    },
  },
});
