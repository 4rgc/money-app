import { resolve } from "node:path"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"
import { localApiProxy } from "./dev-proxy.js"

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss(), localApiProxy()],
  server: {
    host: "127.0.0.1",
    port: 43118,
    strictPort: true,
    allowedHosts: ["127.0.0.1"],
    fs: { strict: true },
  },
  resolve: {
    alias: {
      "@": resolve(import.meta.dirname, "./src"),
    },
  },
})
