import fs from "node:fs";
import path from "node:path";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const FACE_MODEL_FILES = [
  "ssd_mobilenetv1_model-weights_manifest.json",
  "ssd_mobilenetv1_model.bin",
  "face_landmark_68_model-weights_manifest.json",
  "face_landmark_68_model.bin",
  "face_recognition_model-weights_manifest.json",
  "face_recognition_model.bin",
];

/** Serve & bundle local face-api ML model weights at `/face-models/` for instant offline face detection. */
function bundleFaceApiModelsPlugin(): Plugin {
  const modelSrcDir = path.resolve(__dirname, "node_modules/@vladmandic/face-api/model");
  let outDir = path.resolve(__dirname, "dist");

  return {
    name: "picasso-bundle-face-api-models",
    configResolved(cfg) {
      outDir = path.resolve(cfg.root, cfg.build.outDir);
    },
    configureServer(server) {
      server.middlewares.use("/face-models", (req, res, next) => {
        const cleanName = path.basename((req.url || "").split("?")[0]);
        if (!FACE_MODEL_FILES.includes(cleanName)) {
          next();
          return;
        }
        const filePath = path.join(modelSrcDir, cleanName);
        if (!fs.existsSync(filePath)) {
          next();
          return;
        }
        res.setHeader(
          "Content-Type",
          cleanName.endsWith(".json") ? "application/json" : "application/octet-stream"
        );
        res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
        fs.createReadStream(filePath).pipe(res);
      });
    },
    writeBundle() {
      const destDir = path.join(outDir, "face-models");
      fs.mkdirSync(destDir, { recursive: true });
      for (const fname of FACE_MODEL_FILES) {
        const src = path.join(modelSrcDir, fname);
        if (fs.existsSync(src)) {
          fs.copyFileSync(src, path.join(destDir, fname));
        }
      }
    },
  };
}

const host = process.env.TAURI_DEV_HOST;

export default defineConfig({
  plugins: [react(), tailwindcss(), bundleFaceApiModelsPlugin()],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      ignored: ["**/src-tauri/**"],
    },
  },
  worker: {
    format: "es",
  },
  build: {
    target: ["es2022", "chrome105", "safari15"],
    minify: !process.env.TAURI_ENV_DEBUG ? "esbuild" : false,
    sourcemap: !!process.env.TAURI_ENV_DEBUG,
  },
});
