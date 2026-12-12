// ZIP reading is done by the vendored JSZip 3.10.1 (js/jszip.min.js, loaded from
// index.html before this module runs). This file only adapts it to the
// {name, bytes(), text()} shape the rest of the game uses.

// README: a package holds chart.txt (+ diff.txt / music.txt) at its root.
// Look entries up case-insensitively so a differently cased name still resolves.
export function pickFile(files, wanted) {
  const target = wanted.toLowerCase();
  for (const name of Object.keys(files)) {
    const entry = files[name];
    if (!entry || entry.dir) continue;
    const base = name.substring(name.lastIndexOf('/') + 1).toLowerCase();
    if (base === target) return entry;
  }
  return null;
}

export async function readZip(arrayBuffer) {
  // jszip.min.js is a classic script, so it is only available on window.
  const JSZip = window.JSZip;
  if (!JSZip) throw new Error('jszip.min.js failed to load (check js/jszip.min.js)');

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
