import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig(({ mode }) => {
  // Read here, in Node, so the token never reaches the browser bundle.
  const { API_TOKEN } = loadEnv(mode, "../..", "API_TOKEN");
  return {
    plugins: [react()],
    server: {
      port: 5174,
      proxy: {
        "/api": {
          target: "http://127.0.0.1:8790",
          headers: API_TOKEN ? { Authorization: `Bearer ${API_TOKEN}` } : {},
        },
      },
    },
  };
});
