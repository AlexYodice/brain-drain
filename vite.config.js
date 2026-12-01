import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

function offlineShell() {
  return {
    name: "brain-drain-offline-shell",
    apply: "build",
    generateBundle(_options, bundle) {
      const template = readFileSync(new URL("./service-worker.js", import.meta.url), "utf8");
      const assets = [
        "/index.html", "/manifest.webmanifest", "/favicon.png", "/background.gif",
        "/icon-180.png", "/icon-192.png", "/icon-512.png",
        ...Object.keys(bundle).filter((name) => name.startsWith("assets/")).map((name) => `/${name}`),
      ];
      const hash = createHash("sha256").update(template).update(JSON.stringify(assets)).digest("hex").slice(0, 16);
      this.emitFile({
        type: "asset",
        fileName: "sw.js",
        source: template.replace("__CACHE_NAME__", `brain-drain-shell-${hash}`)
          .replace('["__SHELL_ASSETS__"]', JSON.stringify(assets)),
      });
    },
  };
}
export default defineConfig({
  plugins: [react(), offlineShell()],
  server: {
    // The browser calls /api on the Vite origin; Vite forwards to Express.
    // This also makes `npm run dev:phone` work from an iPhone on the LAN.
    proxy: {
      '/api': 'http://127.0.0.1:3001',
      '/health': 'http://127.0.0.1:3001',
    },
  },
})
