import { execSync } from 'node:child_process';
import { resolve } from 'node:path';
import { defineConfig } from 'vite';

let build = 'dev';
try { build = execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); } catch { /* not a git checkout yet */ }

export default defineConfig({
  base: './',
  define: { __BUILD__: JSON.stringify(build) },
  // Two pages: the game, and the overworld sandbox (sandbox.html).
  build: { rollupOptions: { input: { main: resolve(import.meta.dirname, 'index.html'), sandbox: resolve(import.meta.dirname, 'sandbox.html') } } },
});
