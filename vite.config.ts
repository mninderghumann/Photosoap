import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';
import { readFileSync } from 'node:fs';

// The classic editor uses ordered non-module scripts. Copy its existing
// assets verbatim rather than bundling them as ESM or replacing the landing page.
const classicAssets = ['legacy-editor.html','editor.js','premium.css','modules/mask-rendering.js','modules/mask-brush.js','modules/selection-geometry.js','modules/vector-paths.js','modules/typography-layout.js','modules/layer-styles.js'];
export default defineConfig({
  plugins:[react(),{
    name:'classic-editor-assets',apply:'build',
    generateBundle(){for(const fileName of classicAssets)this.emitFile({type:'asset',fileName,source:readFileSync(resolve(__dirname,fileName))});}
  }],
  build:{rollupOptions:{input:{main:resolve(__dirname,'index.html'),editor:resolve(__dirname,'editor.html')}}}
});
