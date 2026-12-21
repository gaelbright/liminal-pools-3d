// ============================================================================
// build-standalone.mjs — Bundles modular Poolrooms 3D PWA into a single
// zero-dependency, CSP-safe self-contained HTML file (standalone.html).
// ============================================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const css = fs.readFileSync(path.join(root, 'css/styles.css'), 'utf8');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');

const jsOrder = [
  'js/math.js',
  'js/shaders.js',
  'js/world.js',
  'js/audio.js',
  'js/renderer.js',
  'js/ui.js',
  'js/main.js'
];

let combinedJs = '(function() {\n"use strict";\n';
for (const rel of jsOrder) {
  let code = fs.readFileSync(path.join(root, rel), 'utf8');
  // Strip ES module import statements (all symbols live in shared IIFE scope)
  code = code.replace(/^\s*import\s+[\s\S]*?from\s+['"][^'"]+['"];?\s*$/gm, '');
  // Strip 'export ' prefix on declarations
  code = code.replace(/^\s*export\s+(const|let|var|function|class)\s+/gm, '$1 ');
  combinedJs += `\n// --- ${rel} ---\n` + code + '\n';
}
combinedJs += '\n})();\n';

// Write temp JS so the bundled IIFE can be syntax-checked with `node --check`
const tmpJs = path.join(os.tmpdir(), 'liminal_pools_bundle_check.js');
fs.writeFileSync(tmpJs, combinedJs, 'utf8');
console.log('Bundle check file:', tmpJs);

// Assemble standalone HTML (zero external links, zero service worker needed)
let outHtml = html
  .replace(/<link\s+rel="manifest"[^>]*>\s*/i, '')
  .replace(/<link\s+rel="stylesheet"\s+href="css\/styles\.css"\s*\/?>/i, () => `<style>\n${css}\n</style>`)
  .replace(/<script\s+type="module"\s+src="js\/main\.js"><\/script>[\s\S]*?<\/body>/i, () => `<script>\n${combinedJs}\n</script>\n</body>`);

fs.writeFileSync(path.join(root, 'standalone.html'), outHtml, 'utf8');
console.log('Bundled standalone.html size:', outHtml.length, 'bytes');
