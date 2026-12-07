import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve, basename } from 'node:path';
import { createReadStream, existsSync, statSync, copyFileSync, readdirSync } from 'node:fs';
import { spawn } from 'node:child_process';

const activeBuilds = new Map<string, Promise<void>>();

function runShell(cmd: string, cwd: string): Promise<void> {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn('sh', ['-c', cmd], { cwd, stdio: 'inherit' });
    child.on('error', rejectPromise);
    child.on('close', (code) => {
      if (code === 0) resolvePromise();
      else rejectPromise(new Error(`Build command exited with code ${code}`));
    });
  });
}

function ensureReleaseBuilt(name: string, rootDir: string): Promise<void> {
  const filePath = resolve(rootDir, 'release', name);
  if (existsSync(filePath) && statSync(filePath).size > 1024) {
    return Promise.resolve();
  }
  const existing = activeBuilds.get(name);
  if (existing) return existing;

  const job = (async () => {
    if (name === 'PhotoTrack-Standalone.html') {
      await runShell('npm run build:standalone', rootDir);
      const releaseDir = resolve(rootDir, 'release');
      const htmlFile = readdirSync(releaseDir).find((f) => f.startsWith('PhotoTrack-') && f.endsWith('.html') && f !== 'PhotoTrack-Standalone.html');
      if (htmlFile) {
        copyFileSync(resolve(releaseDir, htmlFile), filePath);
      }
    } else if (name.includes('arm64')) {
      await runShell('npm run build && npx electron-builder --mac zip --arm64 -c.compression=normal && rm -rf release/mac-arm64', rootDir);
    } else if (name.endsWith('-mac.zip')) {
      await runShell('npm run build && npx electron-builder --mac zip --x64 -c.compression=normal && rm -rf release/mac', rootDir);
    }
  })().finally(() => {
    activeBuilds.delete(name);
  });

  activeBuilds.set(name, job);
  return job;
}

/**
 * Serve pre-built desktop bundles from `/release` via chunked `/api/release-*`
 * endpoints so the browser preview can fetch 8 MB slices over `fetch()`,
 * assemble a `Blob` client-side, and trigger a reliable native download
 * without hitting iframe `<a download>` proxy redirects or 32 MB Cloud Run caps.
 * If the container restarted and cleared `/release`, builds the artifact on demand.
 */
function serveReleasesPlugin(): Plugin {
  return {
    name: 'phototrack-serve-releases',
    configureServer(server) {
      server.middlewares.use('/api/release-info', async (req, res, next) => {
        const url = new URL(req.url || '', 'http://localhost');
        const name = basename(url.searchParams.get('name') || '');
        if (!name) return next();
        try {
          await ensureReleaseBuilt(name, __dirname);
          const filePath = resolve(__dirname, 'release', name);
          if (!existsSync(filePath)) {
            res.statusCode = 404;
            res.end(JSON.stringify({ error: 'Release file not found after build' }));
            return;
          }
          const stat = statSync(filePath);
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ name, size: stat.size }));
        } catch (err) {
          res.statusCode = 500;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ error: err instanceof Error ? err.message : 'Build failed' }));
        }
      });

      server.middlewares.use('/api/release-slice', (req, res, next) => {
        const url = new URL(req.url || '', 'http://localhost');
        const name = basename(url.searchParams.get('name') || '');
        if (!name) return next();
        const filePath = resolve(__dirname, 'release', name);
        if (!existsSync(filePath)) {
          res.statusCode = 404;
          res.end('Not found');
          return;
        }
        const stat = statSync(filePath);
        const start = Math.max(0, Number(url.searchParams.get('start') || 0));
        const end = Math.min(stat.size, Number(url.searchParams.get('end') || stat.size));
        if (start >= end) {
          res.statusCode = 416;
          res.end();
          return;
        }
        res.setHeader('Content-Type', 'application/octet-stream');
        res.setHeader('Content-Length', String(end - start));
        res.setHeader('Cache-Control', 'no-store');
        createReadStream(filePath, { start, end: end - 1 }).pipe(res);
      });
    },
  };
}

/**
 * Emit a classic `<script>` tag rather than `type="module"`.
 *
 * Vite tags the entry as a module regardless of the rollup output format,
 * and Chromium refuses to fetch a module script from a `file://` page —
 * "blocked by CORS policy ... origin 'null'". The desktop app loads exactly
 * that way, so the module tag makes the renderer silently never execute and
 * the window shows only its background colour. The bundle below is already
 * built as an IIFE, so a plain script tag runs it correctly.
 *
 * `defer` is not optional here. Vite puts the entry in `<head>`, and a
 * classic script there executes synchronously during head parsing — before
 * `<body>` and `#root` exist, so `main.tsx` finds no mount point and does
 * nothing, silently. `type="module"` was providing that deferral implicitly;
 * dropping it means asking for it explicitly.
 */
function classicScriptTag(): Plugin {
  return {
    name: 'phototrack-classic-script',
    apply: 'build',
    enforce: 'post',
    transformIndexHtml(html) {
      return html.replace(/ type="module"/g, ' defer').replace(/ crossorigin/g, '');
    },
  };
}

export default defineConfig({
  plugins: [react(), classicScriptTag(), serveReleasesPlugin()],
  /**
   * Relative asset paths, not absolute.
   *
   * The desktop app loads this build off disk through Electron's
   * `loadFile()`, so the page's origin is `file://`. Vite's default base of
   * '/' emits `src="/assets/app.js"`, which under `file://` resolves to the
   * root of the user's disk rather than the app bundle — nothing loads, and
   * the window shows only its own background colour. './' keeps the paths
   * relative to index.html, which is correct both on disk and when served.
   */
  base: './',
  resolve: {
    alias: { '@': resolve(__dirname, 'src') },
  },
  server: {
    host: '0.0.0.0',
    port: 3000,
  },
  build: {
    outDir: 'dist',
    /**
     * A classic IIFE bundle, not an ES module, for the same reason: a module
     * script is fetched under CORS rules and a `file://` page has an opaque
     * origin, so a `type="module"` entry can silently refuse to execute off
     * disk. The standalone build already does this (see
     * vite.standalone.config.ts); the desktop build needs it for the same
     * reason, since it loads from `file://` too.
     */
    rollupOptions: {
      output: {
        format: 'iife',
        inlineDynamicImports: true,
        entryFileNames: 'assets/[name]-[hash].js',
      },
    },
  },
});
