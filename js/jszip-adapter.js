// jszip.min.js is a classic (UMD) script, not an ES module, so it assigns
// window.JSZip when index.html loads it. Re-export it as a module binding.
export const JSZip = window.JSZip;
if (!JSZip) throw new Error('jszip.min.js did not load (check index.html)');
