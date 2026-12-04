import { build } from 'vite';
import vue from '@vitejs/plugin-vue';
import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

// Embed assets in the CLI so the local console works offline and behind its existing auth.
const result = await build({
  root: fileURLToPath(new URL('./', import.meta.url)),
  configFile: false,
  plugins: [vue({ template: { transformAssetUrls: false } })],
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
  build: {
    write: false,
    lib: { entry: fileURLToPath(new URL('./main.ts', import.meta.url)), name: 'BridgeUI', formats: ['iife'] },
  },
});
const files = [result].flat().flatMap(bundle => bundle.output);
const js = files.find(file => file.type === 'chunk').code;
const css = files.filter(file => file.fileName.endsWith('.css')).map(file => file.source).join('\n');
await writeFile(new URL('../src/web/ui.generated.ts', import.meta.url),
  'export const script = ' + JSON.stringify(js.replace(/<\/script/gi, '<\\\/script')) + ';\n' +
  'export const styles = ' + JSON.stringify(css) + ';\n');
