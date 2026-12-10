import { defineConfig } from 'vite';
import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const pdfAssets = new URL('./node_modules/pdfjs-dist/', import.meta.url);

function localPdfAssets() {
  const sources = new Map();
  return {
    name: 'local-pdf-assets',
    async configResolved() {
      for (const dir of ['cmaps', 'standard_fonts']) {
        for (const name of await readdir(new URL(dir + '/', pdfAssets))) {
          sources.set('pdf-assets/' + dir + '/' + name, new URL(dir + '/' + name, pdfAssets));
        }
      }
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const file = sources.get(req.url?.slice(1));
        if (!file) return next();
        readFile(file).then(bytes => res.end(bytes), next);
      });
    },
    async generateBundle() {
      for (const [fileName, source] of sources) {
        this.emitFile({ type:'asset', fileName, source:await readFile(source) });
      }
    }
  };
}

export default defineConfig({
  root: 'src', base: './', plugins: [localPdfAssets()],
  build: {
    outDir: '../dist', emptyOutDir: true, target: 'chrome130',
    rolldownOptions: { input: fileURLToPath(new URL('./src/index.html', import.meta.url)) }
  },
  server: { strictPort: true, port: 5173 }
});
