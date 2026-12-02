import { copyFile, cp } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = new URL('../', import.meta.url);

await build({
  absWorkingDir: fileURLToPath(root),
  entryPoints: {
    background: 'src/entrypoints/background.ts',
    content: 'src/entrypoints/content.ts',
    options: 'src/options/index.ts',
  },
  outdir: 'dist',
  bundle: true,
  platform: 'browser',
  format: 'iife',
  target: 'es2022',
  logLevel: 'info',
});
await Promise.all([
  copyFile(new URL('manifest.json', root), new URL('dist/manifest.json', root)),
  cp(new URL('icons/', root), new URL('dist/icons/', root), { recursive: true }),
  copyFile(new URL('src/options/index.html', root), new URL('dist/options.html', root)),
  copyFile(new URL('src/options/styles.css', root), new URL('dist/options.css', root)),
  copyFile(new URL('node_modules/@zip.js/zip.js/LICENSE', root), new URL('dist/zip-js-LICENSE.txt', root)),
]);
