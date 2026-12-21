// Copies the web game files into ./www so Capacitor can bundle them inside the APK.
import { cpSync, rmSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'www');
const entries = ['index.html', 'manifest.json', 'sw.js', 'css', 'js'];

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
for (const e of entries) {
  const src = join(root, e);
  if (!existsSync(src)) throw new Error(`Falta ${e}`);
  cpSync(src, join(out, e), { recursive: true });
}
console.log(`www/ listo con: ${entries.join(', ')}`);
