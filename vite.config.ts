import { defineConfig } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

// Baut die komplette App in EINE HTML-Datei (release/TroubleTicket.html),
// die per Doppelklick ohne Server und ohne Internet läuft.
export default defineConfig({
  base: './',
  publicDir: false,
  plugins: [viteSingleFile()],
  build: { outDir: 'release', emptyOutDir: true, chunkSizeWarningLimit: 2000 },
  test: { environment: 'node' },
});
