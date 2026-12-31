import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import config from '../../jrydesk.config.json' with { type: 'json' };
import pkg from './package.json' with { type: 'json' };

export default defineConfig({
  plugins: [react()],
  define: { __VERSION__: JSON.stringify(pkg.version), __FORMER_URL__: JSON.stringify(config.formerUrl) },
  // index.html is the page for phones, desktop.html the controller window of JRYDesk for Windows.
  build: { target: 'safari16.4', assetsInlineLimit: 0, rolldownOptions: { input: ['index.html', 'desktop.html'] } },
  server: {
    port: 5199,
    strictPort: true,
    // The server compares Origin with Host, so the proxy must not rewrite Host.
    proxy: { '/ws': { target: 'ws://127.0.0.1:8470', ws: true, changeOrigin: false } },
  },
});
