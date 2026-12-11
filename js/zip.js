// Minimal ZIP reader (STORE + DEFLATE), used to load chart packages.
// Supports UTF-8 encoded filenames via the 0x800 flag.

function readU16(dv, p) { return dv.getUint16(p, true); }
function readU32(dv, p) { return dv.getUint32(p, true); }

function decodeName(dv, nameOff, nameLen, flag) {
  const bytes = new Uint8Array(dv.buffer, dv.byteOffset + nameOff, nameLen);
  if (flag & 0x800) return new TextDecoder('utf-8').decode(bytes);
  return new TextDecoder('ascii').decode(bytes);
}

async function inflateRaw(bytes) {
  if (typeof DecompressionStream === 'function') {
    const ds = new DecompressionStream('deflate-raw');
    const stream = new Blob([bytes]).stream().pipeThrough(ds);
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }
  throw new Error('Compression Streams API unavailable; please use a newer browser');
}

export async function readZip(arrayBuffer) {
  const dv = new DataView(arrayBuffer);
  const u8 = new Uint8Array(arrayBuffer);
  let eocd = -1;
  for (let i = u8.length - 22; i >= 0 && i > u8.length - 65558; i--) {
    if (readU32(dv, i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('not a valid zip file');

  let count = readU16(dv, eocd + 10);
  let cdOff = readU32(dv, eocd + 16);

  // ZIP64 end locator / record (only the fields we need)
  if (count === 0xffff || cdOff === 0xffffffff) {
    let loc = -1;
    for (let i = eocd - 20; i >= 0; i--) {
      if (readU32(dv, i) === 0x07064b50) { loc = i; break; }
    }
    if (loc < 0) throw new Error('unsupported zip64 archive');
    const z64 = Number(dv.getBigUint64(loc + 8, true));
    count = Number(dv.getBigUint64(z64 + 24, true));
    cdOff = Number(dv.getBigUint64(z64 + 40, true));
  }

  const files = {};
  let p = cdOff;
  for (let i = 0; i < count; i++) {
    if (readU32(dv, p) !== 0x02014b50) throw new Error('bad central directory');
    const flag = readU16(dv, p + 8);
    const method = readU16(dv, p + 10);
    const compSize = readU32(dv, p + 20);
    const nameLen = readU16(dv, p + 28);
    const extraLen = readU16(dv, p + 30);
    const commentLen = readU16(dv, p + 32);
    let lhOff = readU32(dv, p + 42);
    const name = decodeName(dv, p + 46, nameLen, flag);

    const lhNameLen = readU16(dv, lhOff + 26);
    const lhExtraLen = readU16(dv, lhOff + 28);
    const dataOff = lhOff + 30 + lhNameLen + lhExtraLen;
    const raw = u8.slice(dataOff, dataOff + compSize);

    files[name] = {
      name,
      async bytes() {
        if (method === 0) return raw;
        if (method === 8) return inflateRaw(raw);
        throw new Error('unsupported compression method: ' + method);
      },
      async text() {
        const b = await this.bytes();
        return new TextDecoder('utf-8').decode(b);
      },
    };

    p += 46 + nameLen + extraLen + commentLen;
  }
  return files;
}
