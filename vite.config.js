import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { VitePWA } from "vite-plugin-pwa";

// Ressources statiques exactes du lockfile. Aucun téléchargement à
// l'ouverture d'une page ordinaire ou pendant l'installation de la PWA.
function localMedia() {
  const assets = new Map([
    ["worker.min.js", "tesseract.js/dist/worker.min.js"],
    ["compress.js", "browser-image-compression/dist/browser-image-compression.js"],
    ...["", "-simd", "-relaxedsimd"].map(flavour => {
      const file = "tesseract-core" + flavour + "-lstm.wasm.js";
      return [file, "tesseract.js-core/" + file];
    }),
    ...["fra", "eng"].map(lang => [lang + ".traineddata",
      "@tesseract.js-data/" + lang + "/4.0.0_best_int/" + lang + ".traineddata.gz"]),
  ]);
  const read = name => {
    const file = assets.get(name);
    const raw = readFileSync("node_modules/" + file);
    return file.endsWith(".gz") ? gunzipSync(raw) : raw;
  };
  return {
    name: "bibli-local-media",
    generateBundle() {
      for (const name of assets.keys()) this.emitFile({ type: "asset", fileName: "ocr/" + name, source: read(name) });
    },
    configureServer(server) {
      server.middlewares.use("/ocr/", (req, res, next) => {
        const name = req.url.slice(1);
        if (!assets.has(name)) return next();
        res.setHeader("Content-Type", name.endsWith(".js") ? "application/javascript" : "application/octet-stream");
        res.end(read(name));
      });
    },
  };
}

// Les cookies d'autres applications du poste ne sont pas nécessaires au SDK.
const sdkHeaders = new Set([
  "accept", "accept-encoding", "accept-language", "accept-profile", "content-profile",
  "apikey", "authorization", "prefer", "range", "range-unit", "cache-control",
  "content-type", "content-length", "content-range", "if-match", "if-none-match",
  "x-client-info", "x-supabase-api-version", "x-upsert", "x-metadata", "x-region",
]);

export default defineConfig({
  server: {
    host: "127.0.0.1",
    proxy: {
      "/bibli-api/": {
        target: "https://supabase.75.119.140.201.nip.io",
        secure: true,
        changeOrigin: true,
        rewrite: path => path.replace(/^\/bibli-api/, ""),
        bypass(request) {
          const { origin, host, authorization } = request.headers;
          if (!/^(?:127\.0\.0\.1|localhost):\d{1,5}$/.test(host) ||
              (origin && origin !== "http://" + host) ||
              (authorization && !/^Bearer [^\s]+$/i.test(authorization))) return false;
          for (const header of Object.keys(request.headers)) {
            if (!sdkHeaders.has(header.toLowerCase())) delete request.headers[header];
          }
        },
        configure(proxy) {
          proxy.on("proxyRes", upstream => { delete upstream.headers["set-cookie"]; });
        },
      },
    },
  },
  plugins: [
    localMedia(),
    react(),
    tailwindcss(),
    VitePWA({
      registerType: "autoUpdate",
      injectRegister: null,
      includeAssets: ["icon-192.png", "icon-512.png"],
      manifest: {
        name: "Bibl'ESI Admin",
        short_name: "Bibl'ESI",
        description: "Gestion de la bibliothèque ESI",
        lang: "fr",
        theme_color: "#35141d",
        background_color: "#35141d",
        display: "standalone",
        start_url: "/",
        icons: [
          {
            src: "/icon-192.png",
            sizes: "192x192",
            type: "image/png",
          },
          {
            src: "/icon-512.png",
            sizes: "512x512",
            type: "image/png",
          },
        ],
      },
      workbox: {
        cleanupOutdatedCaches: true,
        // Une ancienne version installée ne doit pas bloquer les corrections.
        clientsClaim: true,
        skipWaiting: true,
        globPatterns: ["**/*.{js,css,html,png,webp,svg,ico,woff2}"],
        globIgnores: ["**/ocr/**", "**/images/brand/*.png", "**/logo-full.png", "**/logo.png", "**/vite.svg"],
        importScripts: ["/purge-api-cache.js"],
      },
    }),
  ],
  build: {
    rollupOptions: {
      output: {
        manualChunks: {
          vendor: ["react", "react-dom", "react-router-dom"],
          charts: ["recharts"],
          supabase: ["@supabase/supabase-js"],
        },
      },
    },
  },
});
