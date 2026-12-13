import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

const PRECACHE_BLOCK_RE =
  /\/\*\s*__MOONSAFE_PRECACHE_START__\s*\*\/[\s\S]*?\/\*\s*__MOONSAFE_PRECACHE_END__\s*\*\//;

function collectBuildAssets(dir: string, rootDir: string = dir): string[] {
  const entries = readdirSync(dir, { withFileTypes: true });
  const urls: string[] = [];

  for (const entry of entries) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      urls.push(...collectBuildAssets(fullPath, rootDir));
      continue;
    }

    const rel = relative(rootDir, fullPath).replace(/\\/g, "/");
    if (rel === "sw.js" || rel.endsWith(".map")) {
      continue;
    }
    urls.push(`/${rel}`);
  }

  return urls;
}

function moonsafePwaPrecachePlugin(): Plugin {
  let outDir = "dist";

  return {
    name: "moonsafe-pwa-precache",
    apply: "build",
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
    },
    closeBundle() {
      const swPath = join(outDir, "sw.js");
      let swSource: string;
      try {
        swSource = readFileSync(swPath, "utf8");
      } catch {
        return;
      }

      const assets = Array.from(new Set(["/", ...collectBuildAssets(outDir)])).sort();
      const digest = createHash("sha256")
        .update(assets.join("\n"))
        .digest("hex")
        .slice(0, 10);

      const updated = swSource
        .replace(/__MOONSAFE_CACHE_VERSION__/g, `moonsafe-pwa-${digest}`)
        .replace(PRECACHE_BLOCK_RE, JSON.stringify(assets, null, 2));

      writeFileSync(swPath, updated, "utf8");
    },
  };
}

export default defineConfig({
  plugins: [react(), moonsafePwaPrecachePlugin()],
  server: {
    port: 5173,
    allowedHosts: true,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:8000",
        changeOrigin: true,
        ws: true,
        timeout: 120000,
        proxyTimeout: 120000,
      },
    },
  },
});
