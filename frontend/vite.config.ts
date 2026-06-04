import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Dev server proxies /api (REST + WebSocket) to the standalone backend on :8090
// so the frontend can use a relative baseUrl ("/api") with no CORS fuss.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5174,
    proxy: {
      "/api": {
        target: "http://localhost:8090",
        changeOrigin: true,
        ws: true,
      },
    },
  },
});
