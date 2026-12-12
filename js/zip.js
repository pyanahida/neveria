// ZIP reading is done by the vendored JSZip 3.10.1 (see js/jszip.min.js, which
// is loaded from index.html before this module). This file only adapts it to
// the {name, bytes(), text()} shape the game uses.
import { JSZip } from './jszip-adapter.js';

// chart.txt / diff.txt / music.txt are stored at the package root; look them up
// case-insensitively so a differently cased entry still resolves.
export function pickFile(zip, wanted) {
  const target = wanted.toLowerCase();
  for (const name of Object.keys(zip.files)) {
    const entry = zip.files[name];
    if (!entry || entry.dir) continue;
    const base = name.substring(name.lastIndexOf('/') + 1).toLowerCase();
    if (base === target) return entry;
  }
  return null;
}

export async function readZip(arrayBuffer) {
  const zip = await JSZip.loadAsync(arrayBuffer);
  const files = {};
  for (const name of Object.keys(zip.files)) {
    const entry = zip.files[name];
    if (!entry || entry.dir) continue;
    files[name] = {
      name,
      async bytes() { return entry.async('uint8array'); },
      async text() { return entry.async('string'); },
    };
  }
  return files;
}
